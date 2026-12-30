import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  FileJson,
  Languages,
  Link2,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { AddonLinkInfo } from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl } from '../../lib/format';
import { StatusText } from '../StatusText';

interface ExtrasViewProps {
  onCreateAccount: () => void;
  onToast: (message: string, tone?: 'info' | 'error') => void;
}

export function ExtrasView({ onCreateAccount, onToast }: ExtrasViewProps) {
  const [subStatus, setSubStatus] = useState<{ configured: boolean; message: string } | null>(null);
  const [subQuery, setSubQuery] = useState('');
  const [subSearching, setSubSearching] = useState(false);
  const [subResults, setSubResults] = useState<
    Array<{ id: string; fileId: number; release: string; downloadCount: number; fromTrusted: boolean }>
  >([]);

  const [traktStatus, setTraktStatus] = useState<{
    configured: boolean;
    reachable: boolean;
    username: string | null;
    message: string;
    watchlistCount: number;
    historyCount: number;
  } | null>(null);
  const [traktWatchlist, setTraktWatchlist] = useState<
    Array<{ id: string; type: 'movie' | 'series'; title: string; year: string }>
  >([]);
  const [traktHistory, setTraktHistory] = useState<
    Array<{ id: string; type: 'movie' | 'series'; title: string; year: string; watchedAt?: string }>
  >([]);

  const [links, setLinks] = useState<AddonLinkInfo[]>([]);
  const [savedPublicUrl, setSavedPublicUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [generatedModal, setGeneratedModal] = useState<{
    login: string;
    allInOneManifestUrl: string;
    subtitlesManifestUrl: string;
    traktManifestUrl: string;
  } | null>(null);
  const [previewJson, setPreviewJson] = useState<{ title: string; json: string } | null>(null);

  const loadAll = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      const [ss, ts, tl, lk] = await Promise.all([
        api.getSubtitlesStatus(),
        api.getTraktStatus(),
        api.getTraktLists(refresh),
        api.getAddonLinks(),
      ]);
      setSubStatus(ss);
      setTraktStatus(ts);
      setTraktWatchlist(tl.watchlist);
      setTraktHistory(tl.history);
      setLinks(lk.links);
      setSavedPublicUrl(lk.savedPublicUrl ?? lk.envPublicUrl ?? null);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się pobrać statusu dodatków.', 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  async function handleSubSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!subQuery.trim()) return;
    setSubSearching(true);
    try {
      const res = await api.searchSubtitlesPl({ q: subQuery.trim() });
      setSubResults(res.items);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się wyszukać napisów.', 'error');
    } finally {
      setSubSearching(false);
    }
  }

  async function handleGenerateLinks(item: AddonLinkInfo) {
    setBusyAccountId(item.accountRefId);
    try {
      const res = await api.generateAddonLink(item.accountRefId, savedPublicUrl || undefined);
      setGeneratedModal({
        login: res.accountLogin,
        allInOneManifestUrl:
          res.allInOneManifestUrl || res.manifestUrl.replace(/\/manifest\.json$/, '/all/manifest.json'),
        subtitlesManifestUrl:
          res.subtitlesManifestUrl || res.manifestUrl.replace(/\/manifest\.json$/, '/subtitles/manifest.json'),
        traktManifestUrl:
          res.traktManifestUrl || res.manifestUrl.replace(/\/manifest\.json$/, '/trakt/manifest.json'),
      });
      setCopiedUrl(null);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się wygenerować linków.', 'error');
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handleCopy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      onToast('Skopiowano link manifestu.', 'info');
      setTimeout(() => setCopiedUrl((prev) => (prev === url ? null : prev)), 2000);
    } catch {
      onToast('Nie udało się skopiować automatycznie.', 'error');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#E6ECF5] tracking-tight">
            Napisy PL i Trakt
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Automatyczne polskie napisy (OpenSubtitles) oraz synchronizacja listy „Do obejrzenia” i historii z konta Trakt dla Nuvio TV.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadAll(true)}
          className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 self-start sm:self-auto"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Odśwież
        </button>
      </div>

      {/* Subtitles PL */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold text-[#E6ECF5] flex items-center gap-2">
              <Languages className="w-4 h-4 text-[#60A5FA]" />
              Napisy PL (OpenSubtitles)
            </h2>
            <p className="text-xs text-slate-400">
              {subStatus?.message || 'Sprawdzanie konfiguracji...'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className={`text-xs font-semibold ${subStatus?.configured ? 'text-emerald-400' : 'text-amber-300'}`}>
              {subStatus?.configured ? 'Aktywny' : 'Wymaga klucza'}
            </span>
            <button
              type="button"
              onClick={async () => {
                const res = await api.previewSubtitlesManifest();
                setPreviewJson({ title: 'Podgląd manifestu Napisy PL', json: JSON.stringify(res.manifest, null, 2) });
              }}
              className="min-h-[32px] px-2.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs text-slate-200 inline-flex items-center gap-1"
            >
              <FileJson className="w-3.5 h-3.5" />
              Manifest
            </button>
          </div>
        </div>

        {!subStatus?.configured && (
          <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3 text-xs text-slate-400">
            Ustaw zmienną <span className="font-mono text-[#93C5FD]">OPENSUBTITLES_API_KEY</span> na serwerze, aby dodatek automatycznie wyszukiwał polskie napisy do filmów z TorBox, VOD i TMDB.
          </div>
        )}

        {subStatus?.configured && (
          <>
            <form onSubmit={(e) => void handleSubSearch(e)} className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={subQuery}
                onChange={(e) => setSubQuery(e.target.value)}
                placeholder="ID IMDb (np. tt0133093) lub tytuł filmu"
                className="flex-1 min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500"
              />
              <button
                type="submit"
                disabled={subSearching}
                className="min-h-[36px] px-4 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5"
              >
                <Search className="w-3.5 h-3.5" />
                {subSearching ? 'Szukanie...' : 'Szukaj napisów PL'}
              </button>
            </form>
            {subResults.length > 0 && (
              <div className="divide-y divide-[#1D2E4E] rounded-lg border border-[#1D2E4E] overflow-hidden text-xs">
                {subResults.map((s) => (
                  <div key={s.id} className="px-4 py-2.5 flex items-center justify-between gap-2 bg-[#080F1D]">
                    <span className="text-[#E6ECF5] truncate">{s.release}</span>
                    <span className="text-[11px] text-slate-400 shrink-0">
                      Pobrań: {s.downloadCount} {s.fromTrusted ? '· Zweryfikowane' : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </section>

      {/* Trakt */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold text-[#E6ECF5] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#60A5FA]" />
              Synchronizacja Trakt
            </h2>
            <p className="text-xs text-slate-400">
              {traktStatus?.reachable
                ? `Połączono jako ${traktStatus.username || 'konto Trakt'} · Do obejrzenia: ${traktStatus.watchlistCount}, Historia: ${traktStatus.historyCount}.`
                : traktStatus?.message || 'Sprawdzanie konfiguracji...'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className={`text-xs font-semibold ${traktStatus?.reachable ? 'text-emerald-400' : 'text-amber-300'}`}>
              {traktStatus?.reachable ? 'Połączono' : 'Wymaga kluczy'}
            </span>
            <button
              type="button"
              onClick={async () => {
                const res = await api.previewTraktManifest();
                setPreviewJson({ title: 'Podgląd manifestu Trakt', json: JSON.stringify(res.manifest, null, 2) });
              }}
              className="min-h-[32px] px-2.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs text-slate-200 inline-flex items-center gap-1"
            >
              <FileJson className="w-3.5 h-3.5" />
              Manifest
            </button>
          </div>
        </div>

        {!traktStatus?.configured && (
          <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3 text-xs text-slate-400">
            Ustaw zmienne <span className="font-mono text-[#93C5FD]">TRAKT_CLIENT_ID</span> oraz{' '}
            <span className="font-mono text-[#93C5FD]">TRAKT_ACCESS_TOKEN</span> na serwerze, aby zsynchronizować listę „Do obejrzenia” i historię oglądania z Nuvio TV.
          </div>
        )}

        {traktStatus?.reachable && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="space-y-2">
              <div className="font-semibold text-[#E6ECF5]">Do obejrzenia ({traktWatchlist.length})</div>
              <div className="divide-y divide-[#1D2E4E] rounded-lg border border-[#1D2E4E] max-h-60 overflow-y-auto bg-[#080F1D]">
                {traktWatchlist.length === 0 ? (
                  <div className="p-3 text-slate-500">Lista jest pusta.</div>
                ) : (
                  traktWatchlist.slice(0, 20).map((item) => (
                    <div key={`${item.type}-${item.id}`} className="px-3 py-2 flex items-center justify-between gap-2">
                      <span className="text-[#E6ECF5] truncate">{item.title}</span>
                      <span className="text-[11px] text-slate-500 shrink-0">{item.year || item.type}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="space-y-2">
              <div className="font-semibold text-[#E6ECF5]">Ostatnio obejrzane ({traktHistory.length})</div>
              <div className="divide-y divide-[#1D2E4E] rounded-lg border border-[#1D2E4E] max-h-60 overflow-y-auto bg-[#080F1D]">
                {traktHistory.length === 0 ? (
                  <div className="p-3 text-slate-500">Brak wpisów w historii.</div>
                ) : (
                  traktHistory.slice(0, 20).map((item) => (
                    <div key={`${item.type}-${item.id}`} className="px-3 py-2 flex items-center justify-between gap-2">
                      <span className="text-[#E6ECF5] truncate">{item.title}</span>
                      <span className="text-[11px] text-slate-500 shrink-0">{item.year || item.type}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Install links */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5]">Linki dodatków Napisy PL i Trakt dla Nuvio TV</h2>
            <p className="text-xs text-slate-400 mt-0.5">Wygasają automatycznie po końcu abonamentu tak samo jak pozostałe dodatki.</p>
          </div>
          {links.length === 0 && (
            <button type="button" onClick={onCreateAccount} className="min-h-[36px] px-3.5 rounded-lg bg-[#2563EB] text-xs font-semibold text-white">
              Dodaj konto
            </button>
          )}
        </div>
        <div className="divide-y divide-[#1D2E4E]">
          {links.map((item) => (
            <div key={item.accountRefId} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div className="space-y-0.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[#E6ECF5]">{item.login}</span>
                  <StatusText status={item.accountStatus} />
                </div>
                <div className="text-[11px] text-slate-400">Ważne do: {formatDateTimePl(item.endDate)}</div>
              </div>
              <button
                type="button"
                disabled={busyAccountId === item.accountRefId}
                onClick={() => void handleGenerateLinks(item)}
                className="min-h-[36px] px-3.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5 shrink-0"
              >
                <Link2 className="w-3.5 h-3.5" />
                {busyAccountId === item.accountRefId ? 'Generowanie...' : 'Generuj linki'}
              </button>
            </div>
          ))}
        </div>
      </section>

      {generatedModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-xl bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#E6ECF5]">Linki gotowe: {generatedModal.login}</h3>
              <button type="button" onClick={() => setGeneratedModal(null)} aria-label="Zamknij" className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            {[
              { label: '1 link — wszystko w jednym (zalecane)', url: generatedModal.allInOneManifestUrl },
              { label: 'Osobno: Napisy PL (OpenSubtitles)', url: generatedModal.subtitlesManifestUrl },
              { label: 'Osobno: Trakt (Do obejrzenia + Historia)', url: generatedModal.traktManifestUrl },
            ].map((entry) => (
              <div key={entry.url} className="space-y-1">
                <div className="text-[11px] text-slate-300 font-medium">{entry.label}</div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                  <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">{entry.url}</code>
                  <button
                    type="button"
                    onClick={() => void handleCopy(entry.url)}
                    className="min-h-[34px] px-3 rounded-lg bg-[#2563EB] text-xs font-semibold text-white inline-flex items-center gap-1 shrink-0"
                  >
                    {copiedUrl === entry.url ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedUrl === entry.url ? 'Skopiowano' : 'Kopiuj'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {previewJson && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-2xl max-h-[85vh] bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#E6ECF5]">{previewJson.title}</h3>
              <button type="button" onClick={() => setPreviewJson(null)} aria-label="Zamknij" className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <pre className="flex-1 overflow-auto rounded-lg bg-[#060A12] border border-[#1D2E4E] p-4 font-mono text-xs text-slate-300">
              {previewJson.json}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
