import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Cloud,
  Copy,
  FileJson,
  Link2,
  Magnet,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AddonLinkInfo,
  DebridlinkAccountStatus,
  DebridlinkTorrentItem,
  TorboxPolishTag,
} from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl } from '../../lib/format';
import { ConfirmDialog } from '../ConfirmDialog';
import { StatusText } from '../StatusText';

interface DebridlinkViewProps {
  onCreateAccount: () => void;
  onToast: (message: string, tone?: 'info' | 'error') => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

function polishColorClass(tag: TorboxPolishTag): string {
  switch (tag) {
    case 'lektor':
      return 'text-emerald-400';
    case 'dubbing':
      return 'text-sky-400';
    case 'napisy':
      return 'text-amber-300';
    case 'pl':
      return 'text-[#93C5FD]';
    default:
      return 'text-slate-500';
  }
}

export function DebridlinkView({ onCreateAccount, onToast }: DebridlinkViewProps) {
  const [status, setStatus] = useState<DebridlinkAccountStatus | null>(null);
  const [library, setLibrary] = useState<DebridlinkTorrentItem[]>([]);
  const [libraryTotal, setLibraryTotal] = useState(0);
  const [libraryPlCount, setLibraryPlCount] = useState(0);
  const [links, setLinks] = useState<AddonLinkInfo[]>([]);
  const [savedPublicUrl, setSavedPublicUrl] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const [libSearch, setLibSearch] = useState('');
  const [libPlOnly, setLibPlOnly] = useState(false);

  const [magnetInput, setMagnetInput] = useState('');
  const [addingMagnet, setAddingMagnet] = useState(false);

  const [torrentToDelete, setTorrentToDelete] = useState<DebridlinkTorrentItem | null>(null);
  const [deletingTorrent, setDeletingTorrent] = useState(false);

  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [generatedModal, setGeneratedModal] = useState<{
    login: string;
    allInOneManifestUrl: string;
    debridlinkManifestUrl: string;
  } | null>(null);
  const [previewJson, setPreviewJson] = useState<string | null>(null);

  const loadData = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const [statusRes, libRes, linksRes] = await Promise.all([
        api.getDebridlinkStatus(forceRefresh),
        api.getDebridlinkLibrary({ refresh: forceRefresh }),
        api.getAddonLinks(),
      ]);
      setStatus(statusRes);
      setLibrary(libRes.items);
      setLibraryTotal(libRes.total);
      setLibraryPlCount(libRes.plCount);
      setLinks(linksRes.links);
      setSavedPublicUrl(linksRes.savedPublicUrl ?? linksRes.envPublicUrl ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać danych Debrid-Link.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const filteredLibrary = library.filter((item) => {
    if (libPlOnly && item.polishTag === 'none') return false;
    if (libSearch.trim()) {
      const needle = libSearch.trim().toLowerCase();
      return (
        item.name.toLowerCase().includes(needle) ||
        item.videoFiles.some((vf) => vf.shortName.toLowerCase().includes(needle))
      );
    }
    return true;
  });

  async function handleCopyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      onToast('Skopiowano link do schowka.');
      setTimeout(() => setCopiedUrl((prev) => (prev === url ? null : prev)), 2000);
    } catch {
      onToast('Nie udało się skopiować automatycznie — zaznacz link ręcznie.', 'error');
    }
  }

  async function handleAddMagnet(e: React.FormEvent) {
    e.preventDefault();
    if (!magnetInput.trim()) {
      onToast('Wklej poprawny link magnet.', 'error');
      return;
    }
    setAddingMagnet(true);
    try {
      const res = await api.addDebridlinkMagnet(magnetInput.trim());
      setMagnetInput('');
      onToast(res.detail || 'Dodano link magnet do chmury Debrid-Link.');
      await loadData(true);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się dodać linku magnet.', 'error');
    } finally {
      setAddingMagnet(false);
    }
  }

  async function handleConfirmDelete() {
    if (!torrentToDelete) return;
    setDeletingTorrent(true);
    try {
      await api.deleteDebridlinkTorrent(torrentToDelete.id);
      onToast(`Usunięto „${torrentToDelete.name}” z chmury Debrid-Link.`);
      setTorrentToDelete(null);
      await loadData(true);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się usunąć pozycji.', 'error');
    } finally {
      setDeletingTorrent(false);
    }
  }

  async function handleGenerateLink(item: AddonLinkInfo) {
    setBusyAccountId(item.accountRefId);
    try {
      const res = await api.generateAddonLink(item.accountRefId, savedPublicUrl || undefined);
      setGeneratedModal({
        login: res.accountLogin,
        allInOneManifestUrl:
          res.allInOneManifestUrl || res.manifestUrl.replace(/\/manifest\.json$/, '/all/manifest.json'),
        debridlinkManifestUrl:
          res.debridlinkManifestUrl || res.manifestUrl.replace(/\/manifest\.json$/, '/debridlink/manifest.json'),
      });
      await loadData(false);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się wygenerować linku.', 'error');
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handlePreview() {
    try {
      const res = await api.previewDebridlinkManifest();
      setPreviewJson(JSON.stringify(res.manifest, null, 2));
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się pobrać podglądu manifestu.', 'error');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
            Debrid-Link (PL) — Chmura i Seedbox
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Podgląd konta, zarządzanie plikami w chmurze Debrid-Link i strumieniowanie w Nuvio (również w jednym linku All-in-One).
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handlePreview()}
            className="min-h-[38px] px-3.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5"
          >
            <FileJson className="w-4 h-4 text-[#60A5FA]" />
            Podgląd manifestu
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadData(true)}
            className="min-h-[38px] px-3.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            Odśwież
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Account status card */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Cloud className="w-5 h-5 text-[#60A5FA]" />
            <h2 className="text-sm font-semibold text-[#E6ECF5]">Status konta Debrid-Link</h2>
          </div>
          <span
            className={`text-xs font-medium ${
              status?.reachable && status.isPremium
                ? 'text-emerald-400'
                : status?.configured
                  ? 'text-amber-300'
                  : 'text-slate-400'
            }`}
          >
            {loading ? 'Sprawdzanie...' : status?.planLabel || 'Brak połączenia'}
          </span>
        </div>

        {!loading && status && !status.configured && (
          <div className="rounded-lg bg-amber-950/35 border border-amber-700/60 p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs leading-relaxed text-amber-100/95">
              <p className="font-semibold text-amber-300">
                Wymaga ustawienia zmiennej serwerowej DEBRIDLINK_API_KEY
              </p>
              <p>
                Ze względów bezpieczeństwa kluczy API nie wpisuje się w przeglądarce. Dodaj zmienną{' '}
                <span className="font-mono text-white">DEBRIDLINK_API_KEY</span> (z panelu Debrid-Link → API Keys) w ustawieniach serwera{' '}
                <span className="font-semibold">Render → Environment</span> i odśwież stronę.
              </p>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3.5">
            <div className="text-slate-400">Konto</div>
            <div className="mt-1 font-mono text-sm font-semibold text-[#E6ECF5] truncate">
              {status?.accountHint || '—'}
            </div>
          </div>
          <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3.5">
            <div className="text-slate-400">Ważność Premium</div>
            <div className="mt-1 font-mono text-sm font-semibold text-[#E6ECF5]">
              {status?.premiumExpiresAt ? formatDateTimePl(status.premiumExpiresAt) : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3.5">
            <div className="text-slate-400">Pozycji w chmurze</div>
            <div className="mt-1 font-mono text-sm font-semibold text-[#60A5FA] tabular-nums">
              {libraryTotal}
            </div>
          </div>
          <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3.5">
            <div className="text-slate-400">Z wykrytym PL</div>
            <div className="mt-1 font-mono text-sm font-semibold text-emerald-400 tabular-nums">
              {libraryPlCount}
            </div>
          </div>
        </div>
      </section>

      {/* Add magnet form */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Magnet className="w-4 h-4 text-[#60A5FA]" />
          <h2 className="text-sm font-semibold text-[#E6ECF5]">Dodaj link magnet do Debrid-Link</h2>
        </div>
        <form onSubmit={(e) => void handleAddMagnet(e)} className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            value={magnetInput}
            onChange={(e) => setMagnetInput(e.target.value)}
            placeholder="magnet:?xt=urn:btih:..."
            disabled={!status?.configured}
            className="flex-1 min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB] disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={addingMagnet || !status?.configured}
            className="min-h-[38px] px-4 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            {addingMagnet ? 'Dodawanie...' : 'Dodaj do chmury'}
          </button>
        </form>
      </section>

      {/* Cloud Library */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-[#E6ECF5]">
            Pliki w chmurze Debrid-Link ({filteredLibrary.length})
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={libSearch}
                onChange={(e) => setLibSearch(e.target.value)}
                placeholder="Filtruj pliki..."
                className="min-h-[34px] pl-8 pr-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer select-none px-2">
              <input
                type="checkbox"
                checked={libPlOnly}
                onChange={(e) => setLibPlOnly(e.target.checked)}
                className="rounded border-[#1D2E4E] bg-[#060A12]"
              />
              Tylko PL
            </label>
          </div>
        </div>

        {loading ? (
          <div className="p-5 space-y-2">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-12 rounded-lg bg-[#101A2E] animate-pulse" />
            ))}
          </div>
        ) : filteredLibrary.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-slate-500">
            {status?.configured
              ? 'Brak plików spełniających wybrane filtry.'
              : 'Po dodaniu klucza DEBRIDLINK_API_KEY na serwerze zobaczysz tutaj swoją bibliotekę.'}
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {filteredLibrary.map((item) => (
              <div
                key={item.id}
                className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                    <span className="font-semibold text-[#E6ECF5] break-all">{item.name}</span>
                    <span className={`font-medium ${polishColorClass(item.polishTag)}`}>
                      {item.polishLabel}
                    </span>
                    <span className="text-slate-400 font-mono">{item.qualityLabel}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                    {formatBytes(item.sizeBytes)} · {item.videoFiles.length} wideo ·{' '}
                    {item.downloadFinished ? 'Gotowy' : `${Math.round(item.progress * 100)}%`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setTorrentToDelete(item)}
                  aria-label={`Usuń ${item.name}`}
                  className="min-h-[34px] px-3 rounded-lg border border-red-900/60 hover:bg-red-950/40 text-xs text-red-400 inline-flex items-center gap-1.5 shrink-0 self-start sm:self-center"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Usuń
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Account Links */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5]">Linki instalacyjne dla kont ({links.length})</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Zalecany 1 wspólny link All-in-One łączy Debrid-Link, TorBox (z plakatami TMDB), IPTV, VOD, TMDB PL oraz podłączone dodatki zewnętrzne (AIOStreams, AIOMetadata).
            </p>
          </div>
          {links.length === 0 && (
            <button
              type="button"
              onClick={onCreateAccount}
              className="min-h-[36px] px-3 rounded-lg bg-[#2563EB] text-xs font-semibold text-white shrink-0"
            >
              Dodaj konto
            </button>
          )}
        </div>
        {links.length > 0 && (
          <div className="divide-y divide-[#1D2E4E]">
            {links.map((item) => (
              <div key={item.accountRefId} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-[#E6ECF5]">{item.login}</span>
                  <span className="text-slate-600">·</span>
                  <span className="font-mono text-slate-400">{item.accountId}</span>
                  <span className="text-slate-600">·</span>
                  <StatusText status={item.accountStatus} />
                </div>
                <button
                  type="button"
                  disabled={busyAccountId === item.accountRefId}
                  onClick={() => void handleGenerateLink(item)}
                  className="min-h-[36px] px-3.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  {busyAccountId === item.accountRefId ? 'Generowanie...' : 'Generuj link'}
                </button>
              </div>
            ))}
          </div>
        )}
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
              { label: 'Osobno: Debrid-Link (PL)', url: generatedModal.debridlinkManifestUrl },
            ].map((entry) => (
              <div key={entry.url} className="space-y-1">
                <div className="text-[11px] text-slate-300 font-medium">{entry.label}</div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                  <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">{entry.url}</code>
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl(entry.url)}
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
          <div className="w-full max-w-2xl bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-3 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#E6ECF5]">Podgląd manifest.json — Debrid-Link PL</h3>
              <button type="button" onClick={() => setPreviewJson(null)} aria-label="Zamknij" className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <pre className="flex-1 overflow-auto rounded-lg bg-[#060A12] border border-[#1D2E4E] p-4 text-[11px] font-mono text-[#93C5FD]">
              {previewJson}
            </pre>
          </div>
        </div>
      )}

      {torrentToDelete && (
        <ConfirmDialog
          title="Usunąć plik z chmury Debrid-Link?"
          description={`Pozycja „${torrentToDelete.name}” zostanie trwale usunięta z Twojego konta Debrid-Link.`}
          confirmLabel="Usuń"
          destructive
          busy={deletingTorrent}
          onCancel={() => setTorrentToDelete(null)}
          onConfirm={() => void handleConfirmDelete()}
        />
      )}
    </div>
  );
}
