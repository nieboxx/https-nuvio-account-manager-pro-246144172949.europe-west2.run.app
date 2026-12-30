import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  FileJson,
  Film,
  Link2,
  ListPlus,
  Power,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import type { AddonLinkInfo, TmdbBuiltInCatalog, TmdbCustomList, TmdbItem } from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl } from '../../lib/format';
import { ConfirmDialog } from '../ConfirmDialog';
import { StatusText } from '../StatusText';

interface TmdbViewProps {
  onCreateAccount: () => void;
  onToast: (message: string, tone?: 'info' | 'error') => void;
}

function TmdbPoster({ posterUrl, title, type }: { posterUrl: string; title: string; type: 'movie' | 'series' }) {
  const [failed, setFailed] = useState(false);

  if (!posterUrl || failed) {
    return (
      <div className="aspect-[2/3] w-full rounded-lg bg-[#101A2E] border border-[#1D2E4E] flex items-center justify-center text-slate-500">
        {type === 'series' ? <Tv className="w-7 h-7" /> : <Film className="w-7 h-7" />}
      </div>
    );
  }

  return (
    <img
      src={posterUrl}
      alt={title}
      loading="lazy"
      onError={() => setFailed(true)}
      className="aspect-[2/3] w-full rounded-lg bg-[#060A12] border border-[#1D2E4E] object-cover"
    />
  );
}

export function TmdbView({ onCreateAccount, onToast }: TmdbViewProps) {
  const [status, setStatus] = useState<{
    configured: boolean;
    reachable: boolean;
    message: string;
    sampleCount: number;
  } | null>(null);
  const [links, setLinks] = useState<AddonLinkInfo[]>([]);
  const [savedPublicUrl, setSavedPublicUrl] = useState<string | null>(null);
  const [publicUrlCheck, setPublicUrlCheck] = useState<{
    configured: boolean;
    reachable: boolean;
    isCurrentVersion: boolean;
    httpStatus: number | null;
    message: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [browseType, setBrowseType] = useState<'movie' | 'series'>('movie');
  const [browseKind, setBrowseKind] = useState<'trending' | 'top_rated' | 'now_playing'>('trending');
  const [browseGenre, setBrowseGenre] = useState('');
  const [browseSearch, setBrowseSearch] = useState('');
  const [items, setItems] = useState<TmdbItem[]>([]);
  const [genres, setGenres] = useState<Array<{ id: number; name: string }>>([]);
  const [browseLoading, setBrowseLoading] = useState(false);

  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [generatedModal, setGeneratedModal] = useState<{
    login: string;
    tmdbManifestUrl: string;
    iptvManifestUrl?: string;
    vodManifestUrl?: string;
  } | null>(null);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewModal, setPreviewModal] = useState<{
    manifestJson: string;
    configured: boolean;
  } | null>(null);

  const [builtInCatalogs, setBuiltInCatalogs] = useState<TmdbBuiltInCatalog[]>([]);
  const [customLists, setCustomLists] = useState<TmdbCustomList[]>([]);
  const [newListUrlOrId, setNewListUrlOrId] = useState('');
  const [newListName, setNewListName] = useState('');
  const [newListDescription, setNewListDescription] = useState('');
  const [newListContentType, setNewListContentType] = useState<'movie' | 'series' | 'both'>('both');
  const [addingList, setAddingList] = useState(false);
  const [busyListId, setBusyListId] = useState<string | null>(null);
  const [listToDelete, setListToDelete] = useState<TmdbCustomList | null>(null);
  const [deletingList, setDeletingList] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [statusRes, linksRes, listsRes] = await Promise.all([
        api.getTmdbStatus(),
        api.getAddonLinks(),
        api.getTmdbLists(),
      ]);
      setStatus(statusRes);
      setLinks(linksRes.links);
      setSavedPublicUrl(linksRes.savedPublicUrl ?? linksRes.envPublicUrl ?? null);
      setBuiltInCatalogs(listsRes.builtInCatalogs);
      setCustomLists(listsRes.lists);
      void api
        .checkAddonPublicUrl()
        .then((check) => setPublicUrlCheck(check))
        .catch(() => setPublicUrlCheck(null));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać statusu TMDB.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const loadBrowse = useCallback(async () => {
    if (!status?.configured) {
      setItems([]);
      setGenres([]);
      return;
    }
    setBrowseLoading(true);
    try {
      const res = await api.browseTmdb({
        type: browseType,
        kind: browseKind,
        search: browseSearch.trim(),
        genre: browseGenre,
      });
      setItems(res.items);
      setGenres(res.genres);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się pobrać katalogu TMDB.', 'error');
    } finally {
      setBrowseLoading(false);
    }
  }, [status?.configured, browseType, browseKind, browseSearch, browseGenre, onToast]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadBrowse();
    }, 200);
    return () => clearTimeout(timer);
  }, [loadBrowse]);

  async function handleCopyUrl(url: string, label: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      onToast(`Skopiowano ${label}.`, 'info');
      setTimeout(() => setCopiedUrl((prev) => (prev === url ? null : prev)), 2000);
    } catch {
      onToast('Nie udało się skopiować automatycznie — zaznacz tekst ręcznie.', 'error');
    }
  }

  async function handleGenerateTmdbLink(item: AddonLinkInfo) {
    setBusyAccountId(item.accountRefId);
    try {
      const res = await api.generateAddonLink(item.accountRefId, savedPublicUrl || undefined);
      const fallbackTmdb = res.manifestUrl.replace(/\/manifest\.json$/, '/tmdb/manifest.json');
      setGeneratedModal({
        login: res.accountLogin,
        tmdbManifestUrl: res.tmdbManifestUrl || fallbackTmdb,
        iptvManifestUrl: res.iptvManifestUrl,
        vodManifestUrl: res.vodManifestUrl,
      });
      setCopiedUrl(null);
      await loadData();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się wygenerować linku TMDB.', 'error');
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handlePreviewManifest() {
    setPreviewLoading(true);
    try {
      const res = await api.previewTmdbManifest();
      setPreviewModal({
        configured: res.configured,
        manifestJson: JSON.stringify(res.manifest, null, 2),
      });
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się wygenerować podglądu TMDB.', 'error');
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleCreateList(e: React.FormEvent) {
    e.preventDefault();
    const ref = newListUrlOrId.trim();
    if (!ref) {
      onToast('Wklej link do listy TMDB lub wpisz jej numer ID.', 'error');
      return;
    }
    setAddingList(true);
    try {
      const res = await api.createTmdbList({
        listUrlOrId: ref,
        name: newListName.trim() || undefined,
        description: newListDescription.trim() || undefined,
        contentType: newListContentType,
      });
      setCustomLists((prev) => [...prev, res.list]);
      setNewListUrlOrId('');
      setNewListName('');
      setNewListDescription('');
      setNewListContentType('both');
      if (res.list.lastSyncError) {
        onToast(`Dodano listę „${res.list.name}”, ale synchronizacja zgłosiła błąd: ${res.list.lastSyncError}`, 'error');
      } else if (!res.tmdbConfigured) {
        onToast(`Dodano listę „${res.list.name}”. Tytuły wczytają się po dodaniu klucza TMDB_API_KEY na serwerze.`, 'info');
      } else {
        onToast(`Dodano listę „${res.list.name}” (${res.list.itemCount} pozycji).`, 'info');
      }
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się dodać listy TMDB.', 'error');
    } finally {
      setAddingList(false);
    }
  }

  async function handleToggleList(list: TmdbCustomList) {
    setBusyListId(list.id);
    try {
      const res = await api.updateTmdbList(list.id, { isEnabled: !list.isEnabled });
      setCustomLists((prev) => prev.map((item) => (item.id === list.id ? res.list : item)));
      onToast(res.list.isEnabled ? `Włączono listę „${res.list.name}”.` : `Wyłączono listę „${res.list.name}”.`, 'info');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zmienić stanu listy.', 'error');
    } finally {
      setBusyListId(null);
    }
  }

  async function handleSyncList(list: TmdbCustomList) {
    setBusyListId(list.id);
    try {
      const res = await api.syncTmdbList(list.id);
      setCustomLists((prev) => prev.map((item) => (item.id === list.id ? res.list : item)));
      onToast(`Odświeżono listę „${res.list.name}” (${res.fetchedCount} pozycji).`, 'info');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się odświeżyć listy z TMDB.', 'error');
    } finally {
      setBusyListId(null);
    }
  }

  async function handleConfirmDeleteList() {
    if (!listToDelete) return;
    setDeletingList(true);
    try {
      await api.deleteTmdbList(listToDelete.id);
      setCustomLists((prev) => prev.filter((item) => item.id !== listToDelete.id));
      onToast(`Usunięto listę „${listToDelete.name}”.`, 'info');
      setListToDelete(null);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się usunąć listy TMDB.', 'error');
    } finally {
      setDeletingList(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#E6ECF5] tracking-tight flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-[#60A5FA]" />
            Katalog TMDB (PL)
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Polskie tytuły, plakaty, opisy, obsada, oceny, zwiastuny oraz listy odcinków z oficjalnego API TMDB — z mapowaniem IMDb dla Nuvio TV.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={previewLoading}
            onClick={() => void handlePreviewManifest()}
            className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <FileJson className="w-4 h-4 text-[#60A5FA]" />
            Podgląd manifestu
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadData()}
            className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Odśwież
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl bg-red-950/40 border border-red-800/70 p-4 text-xs text-red-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {publicUrlCheck && publicUrlCheck.configured && !publicUrlCheck.isCurrentVersion && (
        <div className="rounded-xl bg-red-950/40 border border-red-800/70 p-4 text-xs text-red-200 flex items-start gap-2.5 leading-relaxed">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
          <div>
            <div className="font-semibold text-red-100">Publiczny serwer wymaga aktualizacji wdrożenia</div>
            <p className="mt-0.5">{publicUrlCheck.message}</p>
          </div>
        </div>
      )}

      {/* Connection status */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="text-sm font-semibold text-[#E6ECF5]">Status połączenia z TMDB API (pl-PL)</div>
            <div className="text-xs text-slate-400">
              {loading
                ? 'Sprawdzanie konfiguracji serwera...'
                : status?.reachable
                  ? `${status.message} Pobrano ${status.sampleCount} tytułów w podglądzie.`
                  : status?.message || 'Oczekiwanie na konfigurację klucza TMDB_API_KEY po stronie serwera.'}
            </div>
          </div>
          {!loading && status && (
            <span
              className={`text-xs font-semibold ${
                status.reachable ? 'text-emerald-400' : 'text-amber-300'
              }`}
            >
              {status.reachable ? 'Aktywny' : 'Wymaga klucza'}
            </span>
          )}
        </div>

        {!loading && status && !status.configured && (
          <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3.5 text-xs text-slate-300 leading-relaxed space-y-1.5">
            <p className="font-medium text-[#E6ECF5]">Jak aktywować dodatek TMDB:</p>
            <ol className="list-decimal list-inside space-y-1 text-slate-400">
              <li>Załóż darmowe konto na <span className="font-mono text-[#93C5FD]">themoviedb.org</span> i wygeneruj klucz API (v3 lub Read Access Token v4).</li>
              <li>Dodaj zmienną środowiskową <span className="font-mono text-[#93C5FD]">TMDB_API_KEY</span> w ustawieniach swojego serwera (np. na Render w zakładce Environment).</li>
              <li>Po restarcie serwera kliknij <span className="text-slate-200 font-medium">Odśwież</span> powyżej — katalogi filmów i seriali po polsku uruchomią się automatycznie.</li>
            </ol>
          </div>
        )}
      </section>

      {/* Built-in Polish TMDB catalogs */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E]">
          <h2 className="text-sm font-semibold text-[#E6ECF5]">
            Wbudowane katalogi TMDB (po polsku)
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Te katalogi i ich polskie opisy są automatycznie widoczne w manifeście dodatku Nuvio TV.
          </p>
        </div>

        {loading && builtInCatalogs.length === 0 ? (
          <div className="px-5 py-6 text-xs text-slate-500">Ładowanie listy katalogów...</div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {builtInCatalogs.map((cat) => (
              <div key={cat.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-[#E6ECF5]">{cat.name}</span>
                    <span className="text-[11px] font-medium text-[#60A5FA]">
                      {cat.type === 'series' ? 'Seriale' : 'Filmy'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">{cat.description}</p>
                </div>
                <div className="text-[11px] text-slate-500 whitespace-nowrap shrink-0 sm:text-right">
                  {cat.supportsSearch && cat.supportsGenre
                    ? 'Wyszukiwarka + gatunki'
                    : cat.supportsSearch
                      ? 'Wyszukiwarka'
                      : 'Lista stron'}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Custom TMDB Lists Manager */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E]">
          <h2 className="text-sm font-semibold text-[#E6ECF5] flex items-center gap-2">
            <ListPlus className="w-4 h-4 text-[#60A5FA]" />
            Twoje własne listy TMDB
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Dodaj publiczną listę z <span className="font-mono text-[#93C5FD]">themoviedb.org/list/...</span> lub wpisz jej numer ID — pojawi się jako osobny katalog po polsku w Nuvio TV.
          </p>
        </div>

        <form onSubmit={(e) => void handleCreateList(e)} className="p-5 border-b border-[#1D2E4E] space-y-3 bg-[#080F1D]">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-5 space-y-1">
              <label htmlFor="tmdb-list-ref" className="block text-[11px] font-medium text-slate-300">
                Link do listy TMDB lub numer ID
              </label>
              <input
                id="tmdb-list-ref"
                type="text"
                value={newListUrlOrId}
                onChange={(e) => setNewListUrlOrId(e.target.value)}
                placeholder="https://www.themoviedb.org/list/8273194 albo 8273194"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <div className="md:col-span-4 space-y-1">
              <label htmlFor="tmdb-list-name" className="block text-[11px] font-medium text-slate-300">
                Nazwa po polsku (opcjonalnie)
              </label>
              <input
                id="tmdb-list-name"
                type="text"
                maxLength={120}
                value={newListName}
                onChange={(e) => setNewListName(e.target.value)}
                placeholder="np. Polskie klasyki sci-fi"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <div className="md:col-span-3 space-y-1">
              <label htmlFor="tmdb-list-type" className="block text-[11px] font-medium text-slate-300">
                Zawartość listy
              </label>
              <select
                id="tmdb-list-type"
                value={newListContentType}
                onChange={(e) => setNewListContentType(e.target.value as 'movie' | 'series' | 'both')}
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
              >
                <option value="both">Filmy i seriale</option>
                <option value="movie">Tylko filmy</option>
                <option value="series">Tylko seriale</option>
              </select>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end gap-3">
            <div className="flex-1 space-y-1">
              <label htmlFor="tmdb-list-desc" className="block text-[11px] font-medium text-slate-300">
                Opis katalogu po polsku (opcjonalnie)
              </label>
              <input
                id="tmdb-list-desc"
                type="text"
                maxLength={500}
                value={newListDescription}
                onChange={(e) => setNewListDescription(e.target.value)}
                placeholder="np. Wybrane filmy i seriale na weekendowy seans..."
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            <button
              type="submit"
              disabled={addingList}
              className="min-h-[38px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <ListPlus className="w-4 h-4" />
              {addingList ? 'Dodawanie...' : 'Dodaj listę'}
            </button>
          </div>
        </form>

        {customLists.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-500">
            Nie dodano jeszcze żadnych własnych list TMDB.
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {customLists.map((list) => {
              const isBusy = busyListId === list.id;
              const typeLabel =
                list.contentType === 'movie'
                  ? 'Filmy'
                  : list.contentType === 'series'
                    ? 'Seriale'
                    : 'Filmy i seriale';

              return (
                <div
                  key={list.id}
                  className="px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold text-[#E6ECF5]">{list.name}</span>
                      <span className="font-mono text-[11px] text-slate-400">#{list.tmdbListId}</span>
                      <span className="text-[11px] font-medium text-[#60A5FA]">{typeLabel}</span>
                      <span
                        className={`text-[11px] font-semibold ${
                          list.isEnabled ? 'text-emerald-400' : 'text-slate-500'
                        }`}
                      >
                        {list.isEnabled ? 'Aktywna' : 'Wyłączona'}
                      </span>
                    </div>
                    {list.description && (
                      <p className="text-xs text-slate-400 leading-relaxed">{list.description}</p>
                    )}
                    <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      <span>Pozycji: {list.itemCount}</span>
                      {list.lastSyncedAt && (
                        <span>Ostatnia synchronizacja: {formatDateTimePl(list.lastSyncedAt)}</span>
                      )}
                      {!status?.configured && (
                        <span className="text-amber-300">Oczekuje na TMDB_API_KEY na serwerze</span>
                      )}
                      {list.lastSyncError && (
                        <span className="text-red-300">Błąd: {list.lastSyncError}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isBusy || !status?.configured}
                      title={!status?.configured ? 'Wymaga klucza TMDB_API_KEY na serwerze' : 'Odśwież pozycje z TMDB'}
                      onClick={() => void handleSyncList(list)}
                      className="min-h-[34px] px-3 py-1 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                      Odśwież
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleToggleList(list)}
                      className="min-h-[34px] px-3 py-1 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Power className="w-3.5 h-3.5" />
                      {list.isEnabled ? 'Wyłącz' : 'Włącz'}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setListToDelete(list)}
                      aria-label={`Usuń listę ${list.name}`}
                      className="min-h-[34px] px-3 py-1 rounded-lg border border-red-900/60 hover:bg-red-950/50 text-xs font-medium text-red-300 inline-flex items-center gap-1.5 disabled:opacity-50"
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
      {status?.configured && status.reachable && (
        <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
          <div className="p-4 sm:px-5 border-b border-[#1D2E4E] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg bg-[#060A12] border border-[#1D2E4E] p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setBrowseType('movie');
                    setBrowseGenre('');
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                    browseType === 'movie' ? 'bg-[#2563EB] text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Filmy
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBrowseType('series');
                    setBrowseGenre('');
                    if (browseKind === 'now_playing') setBrowseKind('trending');
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                    browseType === 'series' ? 'bg-[#2563EB] text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Seriale
                </button>
              </div>

              <select
                value={browseKind}
                onChange={(e) => setBrowseKind(e.target.value as 'trending' | 'top_rated' | 'now_playing')}
                aria-label="Kategoria TMDB"
                className="min-h-[34px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5]"
              >
                <option value="trending">Popularne (Trendy)</option>
                <option value="top_rated">Najlepiej oceniane</option>
                <option value="now_playing">{browseType === 'series' ? 'Aktualnie emitowane' : 'Teraz w kinach'}</option>
              </select>

              <select
                value={browseGenre}
                onChange={(e) => setBrowseGenre(e.target.value)}
                aria-label="Gatunek TMDB"
                className="min-h-[34px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5]"
              >
                <option value="">Wszystkie gatunki</option>
                {genres.map((g) => (
                  <option key={g.id} value={g.name}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="relative w-full lg:w-72">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={browseSearch}
                onChange={(e) => setBrowseSearch(e.target.value)}
                placeholder="Szukaj po tytule..."
                className="w-full min-h-[34px] pl-9 pr-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
          </div>

          <div className="p-4 sm:p-5">
            {browseLoading ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
                {[1, 2, 3, 4, 5, 6].map((i) => (
                  <div key={i} className="aspect-[2/3] rounded-lg bg-[#101A2E] animate-pulse" />
                ))}
              </div>
            ) : items.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                Brak wyników dla wybranych filtrów.
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                {items.slice(0, 18).map((item) => (
                  <div key={item.id} className="space-y-1.5 min-w-0">
                    <TmdbPoster posterUrl={item.poster} title={item.name} type={item.type} />
                    <div className="text-xs font-semibold text-[#E6ECF5] truncate" title={item.name}>
                      {item.name}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-slate-400">
                      <span>{item.releaseInfo || '—'}</span>
                      {item.imdbRating && (
                        <span className="inline-flex items-center gap-0.5 text-amber-300 font-mono">
                          <Star className="w-3 h-3 fill-amber-300" />
                          {item.imdbRating}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Install links per account */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5]">
              Linki dodatku TMDB dla Nuvio TV
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Każdy wygenerowany link działa równolegle z IPTV i VOD i wygasa automatycznie po końcu abonamentu.
            </p>
          </div>
          {links.length === 0 && (
            <button
              type="button"
              onClick={onCreateAccount}
              className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white"
            >
              Dodaj konto
            </button>
          )}
        </div>

        {links.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-500">
            Brak kont subskrypcyjnych. Dodaj konto, aby wygenerować link instalacyjny TMDB.
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {links.map((item) => (
              <div
                key={item.accountRefId}
                className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-[#E6ECF5]">{item.login}</span>
                    <StatusText status={item.accountStatus} />
                    <span className="text-slate-500 font-mono">({item.accountId})</span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Ważne do: {formatDateTimePl(item.endDate)}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyAccountId === item.accountRefId}
                  onClick={() => void handleGenerateTmdbLink(item)}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  {busyAccountId === item.accountRefId ? 'Generowanie...' : 'Generuj link TMDB'}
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
          aria-labelledby="tmdb-generated-title"
        >
          <div className="w-full max-w-xl bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 id="tmdb-generated-title" className="text-base font-semibold text-[#E6ECF5]">
                Link TMDB gotowy: {generatedModal.login}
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
              W Nuvio TV wejdź w <span className="font-semibold">Ustawienia → Dodatki</span> i wklej poniższy adres <span className="font-mono">manifest.json</span>. Wcześniej wygenerowane dodatki IPTV i VOD pozostają aktywne.
            </p>

            <div className="space-y-3">
              <div>
                <div className="text-[11px] font-medium text-slate-300 mb-1.5">
                  Dodatek Katalog TMDB (pl-PL)
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                  <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                    {generatedModal.tmdbManifestUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl(generatedModal.tmdbManifestUrl, 'link TMDB (manifest.json)')}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center justify-center gap-1.5 shrink-0"
                  >
                    {copiedUrl === generatedModal.tmdbManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedUrl === generatedModal.tmdbManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                  </button>
                </div>
              </div>

              {generatedModal.iptvManifestUrl && (
                <div className="pt-2 border-t border-[#1D2E4E]">
                  <div className="text-[11px] font-medium text-slate-400 mb-1">
                    Dodatek IPTV (ten sam token)
                  </div>
                  <code className="block font-mono text-[11px] text-slate-400 break-all select-all">
                    {generatedModal.iptvManifestUrl}
                  </code>
                </div>
              )}

              {generatedModal.vodManifestUrl && (
                <div>
                  <div className="text-[11px] font-medium text-slate-400 mb-1">
                    Dodatek VOD (ten sam token)
                  </div>
                  <code className="block font-mono text-[11px] text-slate-400 break-all select-all">
                    {generatedModal.vodManifestUrl}
                  </code>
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

      {/* Manifest Preview Modal */}
      {previewModal && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tmdb-preview-title"
        >
          <div className="w-full max-w-2xl max-h-[85vh] bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <h3 id="tmdb-preview-title" className="text-base font-semibold text-[#E6ECF5]">
                Podgląd manifestu TMDB (pl-PL)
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
            <pre className="flex-1 overflow-auto rounded-lg bg-[#060A12] border border-[#1D2E4E] p-4 font-mono text-xs text-slate-300 leading-relaxed">
              {previewModal.manifestJson}
            </pre>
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

      {listToDelete && (
        <ConfirmDialog
          title="Usunąć własną listę TMDB?"
          description={`Lista „${listToDelete.name}” (ID ${listToDelete.tmdbListId}) zostanie usunięta z panelu oraz przestanie być wyświetlana jako katalog w dodatku Nuvio TV.`}
          confirmLabel="Usuń listę"
          destructive
          busy={deletingList}
          onCancel={() => setListToDelete(null)}
          onConfirm={() => void handleConfirmDeleteList()}
        />
      )}
    </div>
  );
}
