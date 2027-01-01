import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Copy,
  FileJson,
  FileText,
  Film,
  Link2,
  ListPlus,
  Plus,
  Power,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Tv,
  Upload,
  X,
} from 'lucide-react';
import type { AddonLinkInfo, VodItem, VodLibrary, VodSummary } from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl } from '../../lib/format';
import { StatusText } from '../StatusText';
import { ConfirmDialog } from '../ConfirmDialog';

interface VodViewProps {
  onCreateAccount: () => void;
  onToast: (message: string, tone?: 'info' | 'error') => void;
}

const ITEMS_PAGE_SIZE = 30;

function PosterThumb({ posterUrl, title, type }: { posterUrl: string; title: string; type: 'movie' | 'series' }) {
  const [failed, setFailed] = useState(false);

  if (!posterUrl || failed) {
    return (
      <div className="w-11 h-16 rounded-md bg-[#101A2E] border border-[#1D2E4E] flex items-center justify-center text-slate-500 shrink-0">
        {type === 'series' ? <Tv className="w-4 h-4" /> : <Film className="w-4 h-4" />}
      </div>
    );
  }

  return (
    <img
      src={posterUrl}
      alt={title}
      loading="lazy"
      onError={() => setFailed(true)}
      className="w-11 h-16 rounded-md bg-[#060A12] border border-[#1D2E4E] object-cover shrink-0"
    />
  );
}

export function VodView({ onCreateAccount, onToast }: VodViewProps) {
  const [libraries, setLibraries] = useState<VodLibrary[]>([]);
  const [summary, setSummary] = useState<VodSummary>({
    totalLibraries: 0,
    enabledLibraries: 0,
    totalMovies: 0,
    totalSeries: 0,
    totalEpisodes: 0,
    enabledMovies: 0,
    enabledSeries: 0,
    movieGroups: [],
    seriesGroups: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyLibId, setBusyLibId] = useState<string | null>(null);
  const [deleteLibTarget, setDeleteLibTarget] = useState<VodLibrary | null>(null);

  // Add library form
  const [sourceMode, setSourceMode] = useState<'m3u_url' | 'm3u_text' | 'manual'>('m3u_url');
  const [libName, setLibName] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [m3uContent, setM3uContent] = useState('');
  const [creatingLib, setCreatingLib] = useState(false);
  const [detecting, setDetecting] = useState(false);

  // Items browser
  const [selectedLibId, setSelectedLibId] = useState<string | null>(null);
  const [items, setItems] = useState<VodItem[]>([]);
  const [itemsTotal, setItemsTotal] = useState(0);
  const [itemGroups, setItemGroups] = useState<Array<{ name: string; count: number }>>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [typeFilter, setTypeFilter] = useState<'all' | 'movie' | 'series'>('all');
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState('all');
  const [offset, setOffset] = useState(0);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [deleteItemTarget, setDeleteItemTarget] = useState<VodItem | null>(null);

  // Add manual movie form
  const [showAddMovie, setShowAddMovie] = useState(false);
  const [movieTitle, setMovieTitle] = useState('');
  const [movieGroup, setMovieGroup] = useState('Filmy');
  const [movieYear, setMovieYear] = useState('');
  const [movieRating, setMovieRating] = useState('');
  const [moviePoster, setMoviePoster] = useState('');
  const [movieStream, setMovieStream] = useState('');
  const [movieDesc, setMovieDesc] = useState('');
  const [addingMovie, setAddingMovie] = useState(false);

  // Account addon links & public URL check
  const [links, setLinks] = useState<AddonLinkInfo[]>([]);
  const [effectiveBaseUrl, setEffectiveBaseUrl] = useState('');
  const [savedPublicUrl, setSavedPublicUrl] = useState<string | null>(null);
  const [isPrivatePreviewHost, setIsPrivatePreviewHost] = useState(false);
  const [publicUrlCheck, setPublicUrlCheck] = useState<{
    configured: boolean;
    reachable: boolean;
    isCurrentVersion: boolean;
    httpStatus: number | null;
    message: string;
  } | null>(null);
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const [generatedModal, setGeneratedModal] = useState<{
    login: string;
    vodManifestUrl: string;
    iptvManifestUrl?: string;
    statusManifestUrl: string;
    isPrivatePreviewHost: boolean;
  } | null>(null);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewModal, setPreviewModal] = useState<{
    tab: 'grid' | 'json';
    manifestJson: string;
    movieCount: number;
    seriesCount: number;
    sampleItems: Array<{
      id: string;
      type: 'movie' | 'series';
      title: string;
      groupTitle: string;
      posterUrl: string;
      year: string;
      rating: string;
      episodeCount: number;
    }>;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [vodRes, linksRes] = await Promise.all([
        api.getVodLibraries(),
        api.getAddonLinks(),
      ]);
      setLibraries(vodRes.libraries);
      setSummary(vodRes.summary);
      setLinks(linksRes.links);
      setEffectiveBaseUrl(linksRes.effectiveBaseUrl);
      setSavedPublicUrl(linksRes.savedPublicUrl ?? linksRes.envPublicUrl ?? null);
      setIsPrivatePreviewHost(linksRes.isPrivatePreviewHost);
      setSelectedLibId((prev) => {
        if (prev && vodRes.libraries.some((l) => l.id === prev)) return prev;
        return vodRes.libraries[0]?.id ?? null;
      });
      void api
        .checkAddonPublicUrl()
        .then((check) => setPublicUrlCheck(check))
        .catch(() => setPublicUrlCheck(null));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać bibliotek VOD.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const loadItems = useCallback(
    async (libId: string, t: 'all' | 'movie' | 'series', q: string, g: string, off: number) => {
      setItemsLoading(true);
      try {
        const res = await api.getVodItems(libId, {
          type: t,
          search: q.trim(),
          group: g,
          limit: ITEMS_PAGE_SIZE,
          offset: off,
        });
        setItems(res.items);
        setItemsTotal(res.total);
        setItemGroups(res.groups);
      } catch (err) {
        onToast(err instanceof ApiError ? err.message : 'Nie udało się pobrać listy filmów i seriali.', 'error');
      } finally {
        setItemsLoading(false);
      }
    },
    [onToast],
  );

  useEffect(() => {
    if (!selectedLibId) {
      setItems([]);
      setItemsTotal(0);
      setItemGroups([]);
      return;
    }
    const timer = setTimeout(() => {
      void loadItems(selectedLibId, typeFilter, search, groupFilter, offset);
    }, 180);
    return () => clearTimeout(timer);
  }, [selectedLibId, typeFilter, search, groupFilter, offset, loadItems]);

  const selectedLibrary = libraries.find((l) => l.id === selectedLibId) ?? null;

  async function handleDetectFromIptv() {
    setDetecting(true);
    try {
      const res = await api.detectVodFromIptv();
      if (res.detected.length === 0) {
        onToast('Nie wykryto automatycznego linku VOD w nagłówku aktywnych playlist IPTV.', 'error');
        return;
      }
      const first = res.detected[0]!;
      setSourceMode('m3u_url');
      setSourceUrl(first.vodUrl);
      if (!libName.trim()) {
        setLibName(`VOD — ${first.playlistName}`);
      }
      onToast(`Wykryto bibliotekę VOD z playlisty „${first.playlistName}”. Kliknij „Importuj bibliotekę”.`);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się przeskanować playlist IPTV.', 'error');
    } finally {
      setDetecting(false);
    }
  }

  async function handleCreateLibrary(event: FormEvent) {
    event.preventDefault();
    setCreatingLib(true);
    try {
      const res = await api.createVodLibrary({
        name: libName.trim(),
        sourceType: sourceMode,
        sourceUrl: sourceMode === 'm3u_url' ? sourceUrl.trim() : undefined,
        m3uContent: sourceMode === 'm3u_text' ? m3uContent : undefined,
        isEnabled: true,
      });
      setLibName('');
      setSourceUrl('');
      setM3uContent('');
      setSelectedLibId(res.library.id);
      setOffset(0);
      setGroupFilter('all');
      setSearch('');
      setShowAddMovie(sourceMode === 'manual');
      onToast(
        sourceMode === 'manual'
          ? `Utworzono ręczną bibliotekę VOD „${res.library.name}”.`
          : `Zaimportowano „${res.library.name}”: ${res.importedMovies} filmów, ${res.importedSeries} seriali (${res.importedEpisodes} odcinków).`,
      );
      await loadData();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się dodać biblioteki VOD.', 'error');
    } finally {
      setCreatingLib(false);
    }
  }

  async function handleSyncLibrary(lib: VodLibrary) {
    setBusyLibId(lib.id);
    try {
      const res = await api.syncVodLibrary(lib.id);
      onToast(
        `Odświeżono „${lib.name}”: ${res.syncedMovies} filmów, ${res.syncedSeries} seriali (${res.syncedEpisodes} odcinków).`,
      );
      await loadData();
      if (selectedLibId === lib.id) {
        setOffset(0);
        await loadItems(lib.id, typeFilter, search, groupFilter, 0);
      }
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się odświeżyć biblioteki VOD.', 'error');
      await loadData();
    } finally {
      setBusyLibId(null);
    }
  }

  async function handleToggleLibrary(lib: VodLibrary) {
    setBusyLibId(lib.id);
    try {
      await api.updateVodLibrary(lib.id, { isEnabled: !lib.isEnabled });
      onToast(lib.isEnabled ? `Wyłączono bibliotekę „${lib.name}”.` : `Włączono bibliotekę „${lib.name}”.`);
      await loadData();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zmienić stanu biblioteki.', 'error');
    } finally {
      setBusyLibId(null);
    }
  }

  async function handleConfirmDeleteLibrary() {
    if (!deleteLibTarget) return;
    setBusyLibId(deleteLibTarget.id);
    try {
      await api.deleteVodLibrary(deleteLibTarget.id);
      onToast(`Usunięto bibliotekę VOD „${deleteLibTarget.name}”.`);
      if (selectedLibId === deleteLibTarget.id) setSelectedLibId(null);
      setDeleteLibTarget(null);
      await loadData();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się usunąć biblioteki.', 'error');
    } finally {
      setBusyLibId(null);
    }
  }

  async function handleAddMovie(event: FormEvent) {
    event.preventDefault();
    if (!selectedLibId) return;
    setAddingMovie(true);
    try {
      const res = await api.createVodMovie(selectedLibId, {
        title: movieTitle.trim(),
        groupTitle: movieGroup.trim() || 'Inne',
        year: movieYear.trim(),
        rating: movieRating.trim(),
        posterUrl: moviePoster.trim(),
        streamUrl: movieStream.trim(),
        description: movieDesc.trim(),
        isEnabled: true,
      });
      setMovieTitle('');
      setMovieYear('');
      setMovieRating('');
      setMoviePoster('');
      setMovieStream('');
      setMovieDesc('');
      setShowAddMovie(false);
      onToast(`Dodano film „${res.item.title}”.`);
      await Promise.all([
        loadData(),
        loadItems(selectedLibId, typeFilter, search, groupFilter, offset),
      ]);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się dodać filmu.', 'error');
    } finally {
      setAddingMovie(false);
    }
  }

  async function handleToggleItem(item: VodItem) {
    if (!selectedLibId) return;
    setBusyItemId(item.id);
    try {
      await api.updateVodItem(item.id, { isEnabled: !item.isEnabled });
      onToast(item.isEnabled ? `Ukryto „${item.title}”.` : `Przywrócono „${item.title}”.`);
      await Promise.all([
        loadData(),
        loadItems(selectedLibId, typeFilter, search, groupFilter, offset),
      ]);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zaktualizować pozycji.', 'error');
    } finally {
      setBusyItemId(null);
    }
  }

  async function handleConfirmDeleteItem() {
    if (!deleteItemTarget || !selectedLibId) return;
    setBusyItemId(deleteItemTarget.id);
    try {
      await api.deleteVodItem(deleteItemTarget.id);
      onToast(`Usunięto „${deleteItemTarget.title}”.`);
      setDeleteItemTarget(null);
      const nextOff = items.length === 1 && offset > 0 ? Math.max(0, offset - ITEMS_PAGE_SIZE) : offset;
      setOffset(nextOff);
      await Promise.all([
        loadData(),
        loadItems(selectedLibId, typeFilter, search, groupFilter, nextOff),
      ]);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się usunąć pozycji.', 'error');
    } finally {
      setBusyItemId(null);
    }
  }

  async function handleGenerateVodLink(item: AddonLinkInfo) {
    setBusyAccountId(item.accountRefId);
    try {
      const res = await api.generateAddonLink(item.accountRefId, savedPublicUrl || undefined);
      const fallbackVod = res.manifestUrl.replace(/\/manifest\.json$/, '/vod/manifest.json');
      setGeneratedModal({
        login: res.accountLogin,
        vodManifestUrl: res.vodManifestUrl || fallbackVod,
        iptvManifestUrl: res.iptvManifestUrl,
        statusManifestUrl: res.manifestUrl,
        isPrivatePreviewHost: res.isPrivatePreviewHost,
      });
      setCopiedUrl(null);
      await loadData();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się wygenerować linku VOD.', 'error');
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handlePreviewManifest() {
    setPreviewLoading(true);
    try {
      const res = await api.previewVodManifest();
      setPreviewModal({
        tab: 'grid',
        manifestJson: JSON.stringify(res.manifest, null, 2),
        movieCount: res.movieCount,
        seriesCount: res.seriesCount,
        sampleItems: res.sampleItems,
      });
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się pobrać podglądu VOD.', 'error');
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleCopyUrl(url: string, label: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      onToast(`Skopiowano ${label} do schowka.`);
      setTimeout(() => setCopiedUrl((prev) => (prev === url ? null : prev)), 2500);
    } catch {
      onToast('Nie udało się skopiować automatycznie. Zaznacz adres ręcznie.', 'error');
    }
  }

  const pageStart = itemsTotal === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + ITEMS_PAGE_SIZE, itemsTotal);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
            Filmy i Seriale VOD dla Nuvio TV
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Importuj bibliotekę VOD (filmy i seriale z sezonami oraz odcinkami) jako osobny dodatek Nuvio blokowany po wygaśnięciu abonamentu.
          </p>
        </div>
        <button
          type="button"
          disabled={previewLoading}
          onClick={() => void handlePreviewManifest()}
          className="min-h-[40px] px-4 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-semibold text-slate-200 inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-60"
        >
          <Clapperboard className="w-4 h-4 text-[#60A5FA]" />
          {previewLoading ? 'Ładowanie...' : 'Podgląd manifestu'}
        </button>
      </div>

      {/* Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] px-5 py-4">
          <div className="text-xs text-slate-400">Aktywne filmy</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-[#60A5FA]">
              {summary.enabledMovies}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              z {summary.totalMovies}
            </span>
          </div>
        </div>
        <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] px-5 py-4">
          <div className="text-xs text-slate-400">Aktywne seriale</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-[#E6ECF5]">
              {summary.enabledSeries}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              z {summary.totalSeries}
            </span>
          </div>
        </div>
        <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] px-5 py-4">
          <div className="text-xs text-slate-400">Odcinki w bazie</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-[#E6ECF5]">
              {summary.totalEpisodes}
            </span>
            <span className="text-xs text-slate-500">w {summary.totalLibraries} bibliotekach</span>
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Add Library */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5]">Dodaj bibliotekę VOD</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Automatycznie rozpoznaje filmy, seriale, sezony, odcinki, opisy, oceny, plakaty i informacje audio/wideo.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={detecting}
              onClick={() => void handleDetectFromIptv()}
              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/60 bg-[#101E38] hover:bg-[#15284A] text-xs font-medium text-[#93C5FD] inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {detecting ? 'Skanowanie...' : 'Wykryj z playlisty IPTV'}
            </button>
            <div className="flex flex-wrap items-center gap-1 bg-[#060A12] border border-[#1D2E4E] p-1 rounded-lg">
              {(
                [
                  { id: 'm3u_url', label: 'Link M3U VOD', icon: Link2 },
                  { id: 'm3u_text', label: 'Plik / wklej M3U', icon: FileText },
                  { id: 'manual', label: 'Ręczna', icon: ListPlus },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = sourceMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSourceMode(tab.id)}
                    className={`min-h-[32px] px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                      active ? 'bg-[#2563EB] text-white' : 'text-slate-400 hover:text-[#E6ECF5]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <form onSubmit={handleCreateLibrary} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className={sourceMode === 'm3u_url' ? 'md:col-span-4' : 'md:col-span-10'}>
              <label htmlFor="vod-lib-name" className="block text-xs font-medium text-slate-300 mb-1">
                Nazwa biblioteki
              </label>
              <input
                id="vod-lib-name"
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={libName}
                onChange={(e) => setLibName(e.target.value)}
                placeholder="np. Filmy i Seriale PL"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            {sourceMode === 'm3u_url' && (
              <div className="md:col-span-6">
                <label htmlFor="vod-source-url" className="block text-xs font-medium text-slate-300 mb-1">
                  Adres M3U biblioteki VOD (HTTP/HTTPS)
                </label>
                <input
                  id="vod-source-url"
                  type="url"
                  required
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  placeholder="https://dostawca.pl/play/VOD/...?tv360=m3u"
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
                />
              </div>
            )}

            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={creatingLib}
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                {creatingLib ? 'Importowanie...' : sourceMode === 'manual' ? 'Utwórz' : 'Importuj'}
              </button>
            </div>
          </div>

          {sourceMode === 'm3u_text' && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="vod-m3u-text" className="block text-xs font-medium text-slate-300">
                  Zawartość pliku M3U VOD
                </label>
                <label className="min-h-[32px] px-3 py-1 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-[11px] font-semibold text-[#93C5FD] inline-flex items-center gap-1.5 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  Wgraj plik .m3u / .m3u8
                  <input
                    type="file"
                    accept=".m3u,.m3u8,.txt,audio/x-mpegurl,application/vnd.apple.mpegurl,text/plain"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      if (file.size > 30 * 1024 * 1024) {
                        onToast('Plik M3U VOD przekracza maksymalny rozmiar 30 MB.', 'error');
                        return;
                      }
                      void file
                        .text()
                        .then((text) => {
                          setM3uContent(text);
                          onToast(`Wczytano plik „${file.name}” (${Math.round(file.size / 1024)} KB).`);
                        })
                        .catch(() => {
                          onToast('Nie udało się odczytać wybranego pliku M3U VOD.', 'error');
                        });
                    }}
                  />
                </label>
              </div>
              <textarea
                id="vod-m3u-text"
                required
                rows={5}
                value={m3uContent}
                onChange={(e) => setM3uContent(e.target.value)}
                placeholder={`#EXTM3U\n#EXTINF:-1 group-title="Filmy" tvg-logo="https://...",Przykładowy Film (2025)\nhttps://stream.example.com/movie.mp4`}
                className="w-full px-3 py-2.5 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
              />
              <p className="text-[11px] text-slate-500">
                Jeśli dostawca blokuje serwer kodem <strong>HTTP 403</strong> (np. teleelevidenie), pobierz plik <span className="font-mono">.m3u</span> w przeglądarce i wgraj go przyciskiem powyżej. Limit pliku: 30 MB (do 25 000 pozycji).
              </p>
            </div>
          )}

          {sourceMode === 'm3u_url' && (
            <p className="text-[11px] text-slate-500">
              Duże katalogi VOD (np. 10 000 pozycji) mogą importować się przez 10–25 sekund. Limit pliku: 30 MB.
            </p>
          )}
        </form>
      </section>

      {/* Libraries list */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E]">
          <h2 className="text-sm font-semibold text-[#E6ECF5]">
            Twoje biblioteki VOD ({libraries.length})
          </h2>
        </div>

        {loading ? (
          <div className="p-5 space-y-3">
            {[1, 2].map((i) => (
              <div key={i} className="h-14 rounded-lg bg-[#101A2E] animate-pulse" />
            ))}
          </div>
        ) : libraries.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-2">
            <div className="w-10 h-10 rounded-lg bg-[#101A2E] border border-[#1D2E4E] flex items-center justify-center mx-auto text-[#60A5FA]">
              <Clapperboard className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-semibold text-[#E6ECF5]">Brak bibliotek VOD</h3>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Kliknij „Wykryj z playlisty IPTV” powyżej lub wklej adres M3U VOD od swojego dostawcy.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {libraries.map((lib) => {
              const selected = lib.id === selectedLibId;
              return (
                <div
                  key={lib.id}
                  className={`p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
                    selected ? 'bg-[#101C33]/70' : 'hover:bg-[#0D172B]/50'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-sm">
                      <span className="font-semibold text-[#E6ECF5]">{lib.name}</span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className={`text-xs font-medium ${lib.isEnabled ? 'text-emerald-400' : 'text-slate-500'}`}>
                        {lib.isEnabled ? 'Aktywna' : 'Wyłączona'}
                      </span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="font-mono text-xs text-[#60A5FA] tabular-nums">
                        {lib.movieCount} filmów · {lib.seriesCount} seriali ({lib.episodeCount} odc.)
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-400 font-mono">
                      <span>
                        {lib.sourceHost ||
                          (lib.sourceType === 'm3u_text' ? 'Wgrany plik M3U' : 'Ręczna biblioteka')}
                      </span>
                      {lib.lastSyncedAt && (
                        <span className="text-slate-500 font-sans">
                          Aktualizacja: {formatDateTimePl(lib.lastSyncedAt)}
                        </span>
                      )}
                    </div>
                    {lib.lastSyncError && (
                      <div className="text-xs text-red-400 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>{lib.lastSyncError}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedLibId(lib.id);
                        setOffset(0);
                        setGroupFilter('all');
                        setSearch('');
                      }}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 whitespace-nowrap ${
                        selected ? 'bg-[#2563EB] text-white' : 'border border-[#1D2E4E] hover:bg-[#101A2E] text-slate-200'
                      }`}
                    >
                      <Film className="w-3.5 h-3.5" />
                      Katalog
                    </button>
                    {lib.sourceUrl && (
                      <button
                        type="button"
                        disabled={busyLibId === lib.id}
                        onClick={() => void handleSyncLibrary(lib)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${busyLibId === lib.id ? 'animate-spin' : ''}`} />
                        Odśwież
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyLibId === lib.id}
                      onClick={() => void handleToggleLibrary(lib)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                    >
                      <Power className="w-3.5 h-3.5" />
                      {lib.isEnabled ? 'Wyłącz' : 'Włącz'}
                    </button>
                    <button
                      type="button"
                      disabled={busyLibId === lib.id}
                      onClick={() => setDeleteLibTarget(lib)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-red-900/60 hover:bg-red-950/40 text-xs font-medium text-red-400 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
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
      </section>

      {/* Catalog browser */}
      {selectedLibrary && (
        <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#1D2E4E] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#E6ECF5]">
                Katalog: {selectedLibrary.name}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                {itemsTotal === 0 ? 'Brak pozycji' : `Wyświetlanie ${pageStart}–${pageEnd} z ${itemsTotal}`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAddMovie((prev) => !prev)}
              className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {showAddMovie ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              {showAddMovie ? 'Anuluj' : 'Dodaj film'}
            </button>
          </div>

          {showAddMovie && (
            <form
              onSubmit={handleAddMovie}
              className="p-5 border-b border-[#1D2E4E] bg-[#080F1D] space-y-3"
            >
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-4">
                  <label htmlFor="vod-m-title" className="block text-xs font-medium text-slate-300 mb-1">Tytuł filmu</label>
                  <input
                    id="vod-m-title"
                    type="text"
                    required
                    value={movieTitle}
                    onChange={(e) => setMovieTitle(e.target.value)}
                    placeholder="np. Incepcja"
                    className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div className="md:col-span-3">
                  <label htmlFor="vod-m-group" className="block text-xs font-medium text-slate-300 mb-1">Gatunek / grupa</label>
                  <input
                    id="vod-m-group"
                    type="text"
                    value={movieGroup}
                    onChange={(e) => setMovieGroup(e.target.value)}
                    placeholder="Sci-Fi"
                    className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div className="md:col-span-2">
                  <label htmlFor="vod-m-year" className="block text-xs font-medium text-slate-300 mb-1">Rok</label>
                  <input
                    id="vod-m-year"
                    type="text"
                    maxLength={4}
                    value={movieYear}
                    onChange={(e) => setMovieYear(e.target.value)}
                    placeholder="2024"
                    className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div className="md:col-span-3">
                  <label htmlFor="vod-m-rating" className="block text-xs font-medium text-slate-300 mb-1">Ocena (opc.)</label>
                  <input
                    id="vod-m-rating"
                    type="text"
                    value={movieRating}
                    onChange={(e) => setMovieRating(e.target.value)}
                    placeholder="8.4"
                    className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="vod-m-stream" className="block text-xs font-medium text-slate-300 mb-1">Adres strumienia (URL)</label>
                  <input
                    id="vod-m-stream"
                    type="url"
                    required
                    value={movieStream}
                    onChange={(e) => setMovieStream(e.target.value)}
                    placeholder="https://.../movie.m3u8"
                    className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div>
                  <label htmlFor="vod-m-poster" className="block text-xs font-medium text-slate-300 mb-1">Adres plakatu (opc.)</label>
                  <input
                    id="vod-m-poster"
                    type="url"
                    value={moviePoster}
                    onChange={(e) => setMoviePoster(e.target.value)}
                    placeholder="https://.../poster.jpg"
                    className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
                <div className="flex-1">
                  <label htmlFor="vod-m-desc" className="block text-xs font-medium text-slate-300 mb-1">Opis (opc.)</label>
                  <input
                    id="vod-m-desc"
                    type="text"
                    value={movieDesc}
                    onChange={(e) => setMovieDesc(e.target.value)}
                    placeholder="Krótki opis filmu..."
                    className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={addingMovie}
                  className="min-h-[36px] px-4 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white whitespace-nowrap shrink-0"
                >
                  {addingMovie ? 'Zapisywanie...' : 'Zapisz film'}
                </button>
              </div>
            </form>
          )}

          {/* Filters */}
          <div className="px-5 py-3 border-b border-[#1D2E4E] flex flex-col md:flex-row gap-3">
            <div className="flex items-center gap-1 bg-[#060A12] border border-[#1D2E4E] p-1 rounded-lg shrink-0">
              {(
                [
                  { id: 'all', label: 'Wszystkie' },
                  { id: 'movie', label: 'Filmy' },
                  { id: 'series', label: 'Seriale' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setTypeFilter(t.id);
                    setGroupFilter('all');
                    setOffset(0);
                  }}
                  className={`min-h-[30px] px-3 rounded-md text-xs font-medium whitespace-nowrap ${
                    typeFilter === t.id ? 'bg-[#2563EB] text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setOffset(0);
                }}
                placeholder="Szukaj filmu lub serialu..."
                className="w-full min-h-[38px] pl-9 pr-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            <select
              value={groupFilter}
              onChange={(e) => {
                setGroupFilter(e.target.value);
                setOffset(0);
              }}
              aria-label="Filtruj po kategorii"
              className="min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB] md:w-56"
            >
              <option value="all">Wszystkie kategorie</option>
              {itemGroups.map((g) => (
                <option key={g.name} value={g.name}>
                  {g.name} ({g.count})
                </option>
              ))}
            </select>
          </div>

          {itemsLoading ? (
            <div className="p-5 space-y-2.5">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-16 rounded-lg bg-[#101A2E] animate-pulse" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-slate-500">
              Brak pozycji spełniających kryteria wyszukiwania.
            </div>
          ) : (
            <div className="divide-y divide-[#1D2E4E]">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <PosterThumb posterUrl={item.posterUrl} title={item.title} type={item.type} />
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span className={`font-semibold ${item.isEnabled ? 'text-[#E6ECF5]' : 'text-slate-500 line-through'}`}>
                          {item.title}
                        </span>
                        {item.year && <span className="font-mono text-slate-400">({item.year})</span>}
                        {item.rating && <span className="font-mono text-amber-400">★ {item.rating}</span>}
                      </div>
                      <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>{item.type === 'series' ? `Serial · ${item.episodeCount} odc.` : 'Film'}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.groupTitle}</span>
                        {item.videoInfo && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-slate-500">{item.videoInfo}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={busyItemId === item.id}
                      onClick={() => void handleToggleItem(item)}
                      className="min-h-[34px] px-2.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs text-slate-300 inline-flex items-center gap-1 disabled:opacity-60"
                    >
                      <Power className="w-3.5 h-3.5" />
                      {item.isEnabled ? 'Ukryj' : 'Pokaż'}
                    </button>
                    <button
                      type="button"
                      disabled={busyItemId === item.id}
                      onClick={() => setDeleteItemTarget(item)}
                      aria-label={`Usuń ${item.title}`}
                      className="min-h-[34px] w-[34px] rounded-lg border border-red-900/60 hover:bg-red-950/40 text-red-400 inline-flex items-center justify-center disabled:opacity-60"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {itemsTotal > ITEMS_PAGE_SIZE && (
            <div className="px-5 py-3 border-t border-[#1D2E4E] flex items-center justify-between text-xs text-slate-400">
              <span className="font-mono tabular-nums">
                {pageStart}–{pageEnd} / {itemsTotal}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={offset === 0 || itemsLoading}
                  onClick={() => setOffset((prev) => Math.max(0, prev - ITEMS_PAGE_SIZE))}
                  className="min-h-[34px] px-3 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-slate-200 inline-flex items-center gap-1 disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Poprzednia
                </button>
                <button
                  type="button"
                  disabled={offset + ITEMS_PAGE_SIZE >= itemsTotal || itemsLoading}
                  onClick={() => setOffset((prev) => prev + ITEMS_PAGE_SIZE)}
                  className="min-h-[34px] px-3 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-slate-200 inline-flex items-center gap-1 disabled:opacity-40"
                >
                  Następna
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Nuvio TV Install Links */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] space-y-1">
          <h2 className="text-sm font-semibold text-[#E6ECF5]">
            Instalacja dodatku VOD w Nuvio TV ({links.length})
          </h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            Wygeneruj osobisty link <span className="font-mono text-slate-300">/vod/manifest.json</span> dla wybranego konta. Po wygaśnięciu lub zablokowaniu abonamentu dostęp do filmów i odcinków zostaje natychmiast odcięty.
          </p>
        </div>

        {publicUrlCheck && publicUrlCheck.configured && !publicUrlCheck.isCurrentVersion && (
          <div className="mx-5 mt-4 rounded-lg bg-red-950/40 border border-red-800/70 p-3.5 flex items-start gap-2.5 text-xs text-red-100/95 leading-relaxed">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span>{publicUrlCheck.message}</span>
          </div>
        )}

        {isPrivatePreviewHost && !savedPublicUrl && (
          <div className="mx-5 mt-4 rounded-lg bg-amber-950/35 border border-amber-700/60 p-3.5 flex items-start gap-2.5 text-xs text-amber-100/90">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              Obecny adres ({effectiveBaseUrl || 'podgląd lokalny'}) nie jest publiczny. Ustaw publiczny adres HTTPS w zakładce <strong className="text-amber-200">Dodatek Nuvio</strong>.
            </span>
          </div>
        )}

        {loading ? (
          <div className="p-5 space-y-3">
            {[1, 2].map((i) => (
              <div key={i} className="h-12 rounded-lg bg-[#101A2E] animate-pulse" />
            ))}
          </div>
        ) : links.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-3">
            <p className="text-xs text-slate-400">Brak kont w systemie. Dodaj konto, aby wygenerować link VOD.</p>
            <button
              type="button"
              onClick={onCreateAccount}
              className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              Dodaj konto
            </button>
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {links.map((item) => (
              <div
                key={item.accountRefId}
                className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                    <span className="font-semibold text-[#E6ECF5]">{item.login}</span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="font-mono text-xs text-slate-400">{item.accountId}</span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <StatusText status={item.accountStatus} />
                  </div>
                  <div className="text-xs text-slate-500 font-mono tabular-nums">
                    {item.isActive
                      ? `Aktywny link (${item.tokenPrefix ?? ''}••••)`
                      : item.isRevoked
                        ? 'Link unieważniony'
                        : 'Brak wygenerowanego linku'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyAccountId === item.accountRefId}
                  onClick={() => void handleGenerateVodLink(item)}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busyAccountId === item.accountRefId ? 'animate-spin' : ''}`} />
                  {item.hasToken ? 'Nowy link VOD' : 'Generuj link VOD'}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Generated Link Modal */}
      {generatedModal && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vod-generated-title"
        >
          <div className="w-full max-w-xl bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 id="vod-generated-title" className="text-base font-semibold text-[#E6ECF5]">
                Link VOD gotowy: {generatedModal.login}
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
              Skopiuj adres teraz — ze względów bezpieczeństwa pełny token nie będzie ponownie wyświetlany.
            </p>

            {publicUrlCheck && publicUrlCheck.configured && !publicUrlCheck.isCurrentVersion && (
              <div className="rounded-lg bg-red-950/45 border border-red-800/70 p-3 text-xs text-red-200 leading-relaxed">
                {publicUrlCheck.message}
              </div>
            )}

            <div className="space-y-3">
              <div>
                <div className="text-[11px] font-medium text-slate-300 mb-1.5">
                  Dodatek VOD (Filmy i Seriale) dla Nuvio TV
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                  <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                    {generatedModal.vodManifestUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl(generatedModal.vodManifestUrl, 'link VOD (manifest.json)')}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center justify-center gap-1.5 shrink-0"
                  >
                    {copiedUrl === generatedModal.vodManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedUrl === generatedModal.vodManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                  </button>
                </div>
              </div>

              {generatedModal.iptvManifestUrl && (
                <div className="pt-2 border-t border-[#1D2E4E]">
                  <div className="text-[11px] font-medium text-slate-300 mb-1.5">
                    Dodatek IPTV — Telewizja na żywo (ten sam token)
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                    <code className="flex-1 min-w-0 font-mono text-[11px] text-[#93C5FD] break-all select-all">
                      {generatedModal.iptvManifestUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl(generatedModal.iptvManifestUrl!, 'link IPTV (manifest.json)')}
                      className="min-h-[34px] px-3 py-1 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                    >
                      {copiedUrl === generatedModal.iptvManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedUrl === generatedModal.iptvManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                    </button>
                  </div>
                </div>
              )}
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

      {/* Preview Modal */}
      {previewModal && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vod-preview-title"
        >
          <div className="w-full max-w-2xl bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4 max-h-[88vh] flex flex-col">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 id="vod-preview-title" className="text-base font-semibold text-[#E6ECF5]">
                  Podgląd dodatku VOD w Nuvio TV
                </h3>
                <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                  {previewModal.movieCount} filmów · {previewModal.seriesCount} seriali
                </p>
              </div>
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
                onClick={() => setPreviewModal({ ...previewModal, tab: 'grid' })}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                  previewModal.tab === 'grid' ? 'bg-[#2563EB] text-white' : 'border border-[#1D2E4E] text-slate-300 hover:bg-[#101A2E]'
                }`}
              >
                <Film className="w-3.5 h-3.5" />
                Katalog
              </button>
              <button
                type="button"
                onClick={() => setPreviewModal({ ...previewModal, tab: 'json' })}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                  previewModal.tab === 'json' ? 'bg-[#2563EB] text-white' : 'border border-[#1D2E4E] text-slate-300 hover:bg-[#101A2E]'
                }`}
              >
                <FileJson className="w-3.5 h-3.5" />
                manifest.json
              </button>
            </div>

            {previewModal.tab === 'grid' ? (
              <div className="flex-1 overflow-auto">
                {previewModal.sampleItems.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">
                    Brak aktywnych filmów ani seriali VOD.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {previewModal.sampleItems.map((it) => (
                      <div
                        key={it.id}
                        className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3 flex items-center gap-3"
                      >
                        <PosterThumb posterUrl={it.posterUrl} title={it.title} type={it.type} />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#E6ECF5] truncate">{it.title}</div>
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">
                            {it.type === 'series' ? `Serial (${it.episodeCount} odc.)` : 'Film'} · {it.groupTitle}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <pre className="flex-1 overflow-auto rounded-lg bg-[#060A12] border border-[#1D2E4E] p-4 font-mono text-xs text-slate-300 leading-relaxed">
                {previewModal.manifestJson}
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

      {deleteLibTarget && (
        <ConfirmDialog
          title={`Usunąć bibliotekę VOD „${deleteLibTarget.name}”?`}
          description={`Wszystkie filmy (${deleteLibTarget.movieCount}), seriale (${deleteLibTarget.seriesCount}) i odcinki (${deleteLibTarget.episodeCount}) zostaną trwale usunięte.`}
          confirmLabel="Usuń bibliotekę"
          destructive
          busy={busyLibId === deleteLibTarget.id}
          onCancel={() => setDeleteLibTarget(null)}
          onConfirm={() => void handleConfirmDeleteLibrary()}
        />
      )}

      {deleteItemTarget && (
        <ConfirmDialog
          title={`Usunąć „${deleteItemTarget.title}”?`}
          description="Pozycja zniknie natychmiast z katalogu VOD w Nuvio TV."
          confirmLabel="Usuń"
          destructive
          busy={busyItemId === deleteItemTarget.id}
          onCancel={() => setDeleteItemTarget(null)}
          onConfirm={() => void handleConfirmDeleteItem()}
        />
      )}
    </div>
  );
}
