import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  FileJson,
  HardDrive,
  Image as ImageIcon,
  Link2,
  ListVideo,
  Lock,
  Magnet,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import type {
  AddonLinkInfo,
  TorboxAccountStatus,
  TorboxDuplicateGroup,
  TorboxListLockStatus,
  TorboxPolishTag,
  TorboxSearchCandidate,
  TorboxTorrentItem,
} from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl } from '../../lib/format';
import { ConfirmDialog } from '../ConfirmDialog';
import { StatusText } from '../StatusText';

interface TorboxViewProps {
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

export function TorboxView({ onCreateAccount, onToast }: TorboxViewProps) {
  const [status, setStatus] = useState<TorboxAccountStatus | null>(null);
  const [library, setLibrary] = useState<TorboxTorrentItem[]>([]);
  const [libraryTotal, setLibraryTotal] = useState(0);
  const [libraryPlCount, setLibraryPlCount] = useState(0);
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
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  // Library filters
  const [libSearch, setLibSearch] = useState('');
  const [libPlOnly, setLibPlOnly] = useState(false);

  // Add magnet form
  const [magnetInput, setMagnetInput] = useState('');
  const [magnetName, setMagnetName] = useState('');
  const [onlyIfCached, setOnlyIfCached] = useState(false);
  const [addingMagnet, setAddingMagnet] = useState(false);

  // Delete dialog
  const [torrentToDelete, setTorrentToDelete] = useState<TorboxTorrentItem | null>(null);
  const [deletingTorrent, setDeletingTorrent] = useState(false);

  // Unified search (library + external)
  const [searchQuery, setSearchQuery] = useState('');
  const [searchType, setSearchType] = useState<'movie' | 'series'>('movie');
  const [searchSeason, setSearchSeason] = useState('');
  const [searchEpisode, setSearchEpisode] = useState('');
  const [searchPlOnly, setSearchPlOnly] = useState(true);
  const [searching, setSearching] = useState(false);
  const [searchDone, setSearchDone] = useState(false);
  const [resolvedTitle, setResolvedTitle] = useState<string | null>(null);
  const [resolvedImdbId, setResolvedImdbId] = useState<string | null>(null);
  const [libraryMatches, setLibraryMatches] = useState<TorboxSearchCandidate[]>([]);
  const [externalMatches, setExternalMatches] = useState<TorboxSearchCandidate[]>([]);
  const [externalNote, setExternalNote] = useState<string | null>(null);
  const [addingHash, setAddingHash] = useState<string | null>(null);

  // Link generation & preview modals
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [generatedModal, setGeneratedModal] = useState<{
    login: string;
    torboxManifestUrl: string;
    torboxM3uUrl?: string;
    tmdbManifestUrl?: string;
    iptvManifestUrl?: string;
    vodManifestUrl?: string;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewManifestJson, setPreviewManifestJson] = useState<string | null>(null);

  // M3U playlist summary & auto-refresh
  const [m3uCounts, setM3uCounts] = useState<{
    Filmy: number;
    Seriale: number;
    Inne: number;
    total: number;
    dedupedCount?: number;
  }>({ Filmy: 0, Seriale: 0, Inne: 0, total: 0, dedupedCount: 0 });
  const [m3uCategory, setM3uCategory] = useState<'all' | 'Filmy' | 'Seriale' | 'Inne'>('all');
  const [m3uDedupe, setM3uDedupe] = useState(true);
  const [m3uCleanTitles, setM3uCleanTitles] = useState(true);
  const [autoRefreshMinutes, setAutoRefreshMinutes] = useState<number>(5);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [refreshingPosters, setRefreshingPosters] = useState(false);
  const [posterStats, setPosterStats] = useState<{ matched: number; eligible: number } | null>(null);

  // Duplicates cleanup
  const [dupGroups, setDupGroups] = useState<TorboxDuplicateGroup[]>([]);
  const [dupCount, setDupCount] = useState(0);
  const [dupBytes, setDupBytes] = useState(0);
  const [confirmCleanupDups, setConfirmCleanupDups] = useState(false);
  const [cleaningDups, setCleaningDups] = useState(false);

  // Global TorBox M3U list lock timer
  const [listLock, setListLock] = useState<TorboxListLockStatus | null>(null);
  const [lockBusy, setLockBusy] = useState(false);
  const [lockDateInput, setLockDateInput] = useState('');
  const [lockTickMs, setLockTickMs] = useState(() => Date.now());
  const [accountActionBusyId, setAccountActionBusyId] = useState<string | null>(null);

  const loadData = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError('');
    try {
      const [statusRes, libRes, linksRes, m3uRes, dupRes, lockRes] = await Promise.all([
        api.getTorboxStatus(forceRefresh),
        api.getTorboxLibrary({ refresh: forceRefresh }),
        api.getAddonLinks(),
        api.getTorboxPlaylistSummary(forceRefresh, m3uDedupe).catch(() => null),
        api.getTorboxDuplicates(forceRefresh).catch(() => null),
        api.getTorboxListLock().catch(() => null),
      ]);
      setStatus(statusRes);
      setLibrary(libRes.items);
      setLibraryTotal(libRes.total);
      setLibraryPlCount(libRes.plCount ?? libRes.items.filter((i) => i.polishTag !== 'none').length);
      if (m3uRes) {
        setM3uCounts(m3uRes.counts);
      }
      if (dupRes) {
        setDupGroups(dupRes.groups);
        setDupCount(dupRes.duplicateCount);
        setDupBytes(dupRes.reclaimableBytes);
      }
      if (lockRes) {
        setListLock(lockRes.lock);
      }
      setLastRefreshedAt(new Date().toISOString());
      setLinks(linksRes.links);
      setSavedPublicUrl(linksRes.savedPublicUrl ?? linksRes.envPublicUrl ?? null);
      void api
        .checkAddonPublicUrl()
        .then((check) => setPublicUrlCheck(check))
        .catch(() => setPublicUrlCheck(null));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać danych TorBox.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [m3uDedupe]);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  useEffect(() => {
    const tick = window.setInterval(() => setLockTickMs(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);

  useEffect(() => {
    if (autoRefreshMinutes <= 0) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadData(true);
      }
    }, autoRefreshMinutes * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [autoRefreshMinutes, loadData]);

  function formatRemainingShort(targetIso: string | null, nowMs: number): string {
    if (!targetIso) return 'Bez limitu';
    const diff = Date.parse(targetIso) - nowMs;
    if (!Number.isFinite(diff) || diff <= 0) return 'Wygasło (zablokowana)';
    const totalSec = Math.floor(diff / 1000);
    const d = Math.floor(totalSec / 86400);
    const h = Math.floor((totalSec % 86400) / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (d > 0) return `${d} d ${h} godz. ${m} min`;
    if (h > 0) return `${h} godz. ${m} min ${s} s`;
    return `${m} min ${s} s`;
  }

  async function handleRefreshPosters() {
    if (refreshingPosters) return;
    setRefreshingPosters(true);
    try {
      const res = await api.refreshTorboxPosters();
      setPosterStats({ matched: res.matchedCount, eligible: res.eligibleCount });
      onToast(
        `Odświeżono plakaty: dopasowano ${res.matchedCount} z ${res.eligibleCount} pozycji (TMDB + Cinemeta).`,
        'info',
      );
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Nie udało się odświeżyć plakatów.',
        'error',
      );
    } finally {
      setRefreshingPosters(false);
    }
  }

  async function handleCleanupAllDuplicates() {
    const ids = dupGroups.flatMap((g) => g.duplicates.map((d) => d.id));
    if (ids.length === 0 || cleaningDups) return;
    setCleaningDups(true);
    try {
      const res = await api.cleanupTorboxDuplicates(ids);
      setDupGroups(res.groups);
      setDupCount(res.duplicateCount);
      setDupBytes(res.reclaimableBytes);
      setConfirmCleanupDups(false);
      onToast(
        `Usunięto ${res.deletedCount} duplikatów z TorBox${res.failedCount > 0 ? ` (błędy: ${res.failedCount})` : ''}.`,
        res.failedCount > 0 ? 'error' : 'info',
      );
      await loadData(true);
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Nie udało się usunąć duplikatów.',
        'error',
      );
    } finally {
      setCleaningDups(false);
    }
  }

  async function handleLockAction(payload: {
    action: 'lock' | 'unlock' | 'set_duration' | 'add_duration' | 'set_expires_at' | 'clear_timer';
    durationMinutes?: number;
    expiresAt?: string;
    reason?: string;
  }) {
    setLockBusy(true);
    try {
      const res = await api.updateTorboxListLock(payload);
      setListLock(res.lock);
      onToast(res.lock.message, 'info');
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Nie udało się zmienić blokady listy.',
        'error',
      );
    } finally {
      setLockBusy(false);
    }
  }

  async function handleQuickAccountTime(item: AddonLinkInfo, hours: number) {
    setAccountActionBusyId(item.accountRefId);
    try {
      await api.renewAccount(item.accountRefId, {
        durationDays: hours >= 24 ? Math.floor(hours / 24) : 0,
        durationHours: hours < 24 ? hours : hours % 24,
        mode: 'extend',
      });
      onToast(`Dodano +${hours >= 24 ? `${hours / 24} dni` : `${hours} godz.`} dla ${item.login}.`, 'info');
      await loadData(false);
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Nie udało się przedłużyć czasu konta.',
        'error',
      );
    } finally {
      setAccountActionBusyId(null);
    }
  }

  async function handleQuickAccountLock(item: AddonLinkInfo) {
    setAccountActionBusyId(item.accountRefId);
    const nextStatus: 'active' | 'suspended' =
      item.accountStatus === 'active' ? 'suspended' : 'active';
    try {
      await api.changeAccountStatus(item.accountRefId, {
        status: nextStatus,
        reason:
          nextStatus === 'suspended'
            ? 'Blokada listy z zakładki TorBox'
            : 'Odblokowanie listy z zakładki TorBox',
      });
      onToast(
        nextStatus === 'suspended'
          ? `Zablokowano listę dla konta ${item.login}.`
          : `Odblokowano listę dla konta ${item.login}.`,
        'info',
      );
      await loadData(false);
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Nie udało się zmienić blokady konta.',
        'error',
      );
    } finally {
      setAccountActionBusyId(null);
    }
  }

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

  async function handleAddMagnet(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = magnetInput.trim();
    if (!trimmed) {
      onToast('Wklej link magnet z prefixem magnet:?xt=urn:btih:...', 'error');
      return;
    }
    setAddingMagnet(true);
    try {
      const res = await api.addTorboxMagnet({
        magnet: trimmed,
        name: magnetName.trim() || undefined,
        addOnlyIfCached: onlyIfCached,
      });
      setMagnetInput('');
      setMagnetName('');
      onToast(res.detail || 'Dodano link magnet do chmury TorBox.', 'info');
      await loadData(true);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się dodać linku magnet.', 'error');
    } finally {
      setAddingMagnet(false);
    }
  }

  async function handleAddCandidateToCloud(item: TorboxSearchCandidate) {
    setAddingHash(item.hash);
    try {
      const res = await api.addTorboxMagnet({
        magnet: `magnet:?xt=urn:btih:${item.hash}`,
        name: item.title.slice(0, 160),
        addOnlyIfCached: item.cached,
      });
      onToast(`Dodano do chmury TorBox: ${item.title.slice(0, 60)}.`, 'info');
      if (res.torrentId) {
        await loadData(true);
      }
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się dodać pozycji do TorBox.', 'error');
    } finally {
      setAddingHash(null);
    }
  }

  async function handleConfirmDelete() {
    if (!torrentToDelete) return;
    setDeletingTorrent(true);
    try {
      await api.deleteTorboxTorrent(torrentToDelete.id);
      setLibrary((prev) => prev.filter((item) => item.id !== torrentToDelete.id));
      setLibraryTotal((prev) => Math.max(0, prev - 1));
      onToast(`Usunięto „${torrentToDelete.name}” z chmury TorBox.`, 'info');
      setTorrentToDelete(null);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się usunąć pozycji z TorBox.', 'error');
    } finally {
      setDeletingTorrent(false);
    }
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      onToast('Wpisz tytuł filmu/serialu lub ID IMDb (np. tt0133093).', 'error');
      return;
    }
    setSearching(true);
    setSearchDone(false);
    setExternalNote(null);
    try {
      const res = await api.searchTorbox({
        q,
        type: searchType,
        season: searchType === 'series' && searchSeason ? Number(searchSeason) || undefined : undefined,
        episode: searchType === 'series' && searchEpisode ? Number(searchEpisode) || undefined : undefined,
        plOnly: searchPlOnly,
      });
      setResolvedTitle(res.resolvedTitle);
      setResolvedImdbId(res.resolvedImdbId);
      setLibraryMatches(res.libraryMatches);
      setExternalMatches(res.externalMatches);
      setExternalNote(res.externalNote);
      setSearchDone(true);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Błąd podczas wyszukiwania w TorBox.', 'error');
    } finally {
      setSearching(false);
    }
  }

  async function handleGenerateTorboxLink(item: AddonLinkInfo) {
    setBusyAccountId(item.accountRefId);
    try {
      const res = await api.generateAddonLink(item.accountRefId, savedPublicUrl || undefined);
      const fallbackUrl = res.manifestUrl.replace(/\/manifest\.json$/, '/torbox/manifest.json');
      const fallbackM3u = res.manifestUrl.replace(/\/manifest\.json$/, '/torbox/playlist.m3u');
      const baseM3u = res.torboxM3uUrl || fallbackM3u;
      const m3uParams = new URLSearchParams();
      if (m3uCategory !== 'all') m3uParams.set('category', m3uCategory);
      if (!m3uDedupe) m3uParams.set('dedupe', 'false');
      if (!m3uCleanTitles) m3uParams.set('cleanTitles', 'false');
      const m3uQs = m3uParams.toString();
      const categoryM3u = m3uQs ? `${baseM3u}?${m3uQs}` : baseM3u;
      setGeneratedModal({
        login: res.accountLogin,
        torboxManifestUrl: res.torboxManifestUrl || fallbackUrl,
        torboxM3uUrl: categoryM3u,
        tmdbManifestUrl: res.tmdbManifestUrl,
        iptvManifestUrl: res.iptvManifestUrl,
        vodManifestUrl: res.vodManifestUrl,
      });
      setCopiedUrl(null);
      await loadData(false);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się wygenerować linku TorBox.', 'error');
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handlePreviewManifest() {
    setPreviewLoading(true);
    try {
      const res = await api.previewTorboxManifest();
      setPreviewManifestJson(JSON.stringify(res.manifest, null, 2));
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się pobrać podglądu manifestu.', 'error');
    } finally {
      setPreviewLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#E6ECF5] tracking-tight flex items-center gap-2">
            <HardDrive className="w-5 h-5 text-[#60A5FA]" />
            TorBox (PL)
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Chmura TorBox oraz wyszukiwarka filmów i seriali z biblioteki i poza nią — z priorytetem na Lektor PL, Dubbing PL i Napisy PL.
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
            disabled={loading || refreshing}
            onClick={() => void loadData(true)}
            className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`} />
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

      {/* Account status */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="text-sm font-semibold text-[#E6ECF5]">Status konta TorBox</div>
            <div className="text-xs text-slate-400">
              {loading
                ? 'Sprawdzanie konfiguracji serwera...'
                : status?.reachable
                  ? status.accountHint
                    ? `${status.message} (${status.accountHint})`
                    : status.message
                  : status?.message || 'Oczekiwanie na konfigurację TORBOX_API_KEY po stronie serwera.'}
            </div>
          </div>
          {!loading && status && (
            <span
              className={`text-xs font-semibold ${
                status.reachable ? 'text-emerald-400' : 'text-amber-300'
              }`}
            >
              {status.reachable ? `Połączono · ${status.planLabel}` : status.configured ? 'Błąd połączenia' : 'Wymaga klucza'}
            </span>
          )}
        </div>

        {!loading && status?.reachable && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-[#1D2E4E]">
            <div className="space-y-0.5">
              <div className="text-[11px] text-slate-500">Plan TorBox</div>
              <div className="text-sm font-semibold text-[#E6ECF5]">{status.planLabel}</div>
            </div>
            <div className="space-y-0.5">
              <div className="text-[11px] text-slate-500">Ważność konta</div>
              <div className="text-sm font-semibold text-[#E6ECF5]">
                {status.premiumExpiresAt ? formatDateTimePl(status.premiumExpiresAt) : status.isSubscribed ? 'Aktywne' : 'Darmowy'}
              </div>
            </div>
            <div className="space-y-0.5">
              <div className="text-[11px] text-slate-500">Pliki w chmurze / PL</div>
              <div className="text-sm font-semibold text-[#E6ECF5] font-mono tabular-nums">
                {status.activeTorrentsCount} / {status.plReadyCount}
              </div>
            </div>
            <div className="space-y-0.5">
              <div className="text-[11px] text-slate-500">Łącznie pobrano</div>
              <div className="text-sm font-semibold text-[#E6ECF5] font-mono tabular-nums">
                {formatBytes(status.totalDownloadedBytes)}
              </div>
            </div>
          </div>
        )}

        {!loading && status && !status.configured && (
          <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3.5 text-xs text-slate-300 leading-relaxed space-y-1.5">
            <p className="font-medium text-[#E6ECF5]">Jak podpiąć konto TorBox:</p>
            <ol className="list-decimal list-inside space-y-1 text-slate-400">
              <li>Zaloguj się na <span className="font-mono text-[#93C5FD]">torbox.app</span>, przejdź do <span className="text-slate-200">Settings → API</span> i skopiuj swój klucz API.</li>
              <li>Dodaj zmienną środowiskową <span className="font-mono text-[#93C5FD]">TORBOX_API_KEY</span> w ustawieniach serwera (np. na Render w zakładce Environment).</li>
              <li>Po restarcie serwera kliknij <span className="text-slate-200 font-medium">Odśwież</span> — klucz nigdy nie trafia do przeglądarki ani linków Nuvio TV.</li>
            </ol>
          </div>
        )}
      </section>

      {/* M3U Playlist & Auto-refresh */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5] flex items-center gap-2">
              <ListVideo className="w-4 h-4 text-[#60A5FA]" />
              Playlista M3U TorBox (Filmy / Seriale / Inne)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Automatyczne dzielenie biblioteki TorBox na kategorie <strong className="text-slate-200">Filmy</strong>, <strong className="text-slate-200">Seriale</strong> i <strong className="text-slate-200">Inne</strong> oraz odświeżanie listy w tle (serwer co 10 min + panel).
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <label htmlFor="tb-auto-refresh" className="text-xs text-slate-400 whitespace-nowrap">
              Auto-odświeżanie:
            </label>
            <select
              id="tb-auto-refresh"
              value={autoRefreshMinutes}
              onChange={(e) => setAutoRefreshMinutes(Number(e.target.value))}
              className="min-h-[36px] px-2.5 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
            >
              <option value={0}>Wyłączone</option>
              <option value={2}>Co 2 min</option>
              <option value={5}>Co 5 min</option>
              <option value={10}>Co 10 min</option>
              <option value={30}>Co 30 min</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-[#1D2E4E]">
          {(
            [
              { id: 'all', label: 'Wszystkie', value: m3uCounts.total },
              { id: 'Filmy', label: 'Filmy', value: m3uCounts.Filmy },
              { id: 'Seriale', label: 'Seriale', value: m3uCounts.Seriale },
              { id: 'Inne', label: 'Inne', value: m3uCounts.Inne },
            ] as const
          ).map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setM3uCategory(cat.id)}
              className={`rounded-lg border p-3 text-left transition-colors ${
                m3uCategory === cat.id
                  ? 'bg-[#12203B] border-[#2563EB] text-white'
                  : 'bg-[#060A12] border-[#1D2E4E] text-slate-300 hover:border-[#2B4677]'
              }`}
            >
              <div className="text-[11px] text-slate-400">{cat.label}</div>
              <div className="text-lg font-bold font-mono tabular-nums mt-0.5">{cat.value}</div>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
            <span>
              Wybrana kategoria:{' '}
              <strong className="text-slate-200">
                {m3uCategory === 'all' ? 'Wszystkie' : m3uCategory}
              </strong>
            </span>
            <span>·</span>
            <span>
              Plakaty:{' '}
              <strong className="text-emerald-400">
                {status?.tmdbConfigured ? 'TMDB + Cinemeta' : 'Cinemeta (bez klucza)'}
              </strong>
              {posterStats && (
                <span className="ml-1 font-mono text-slate-200">
                  ({posterStats.matched}/{posterStats.eligible})
                </span>
              )}
            </span>
            {m3uCounts.dedupedCount ? (
              <>
                <span>·</span>
                <span className="text-amber-300">
                  Ukryto duplikatów: {m3uCounts.dedupedCount}
                </span>
              </>
            ) : null}
          </div>
          {lastRefreshedAt && (
            <span className="text-xs text-slate-500">
              Ostatnie odświeżenie: {formatDateTimePl(lastRefreshedAt)}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#1D2E4E]">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={m3uDedupe}
                onChange={(e) => setM3uDedupe(e.target.checked)}
                className="rounded border-[#1D2E4E] bg-[#060A12] text-[#2563EB]"
              />
              Ukryj powtarzające się filmy na liście M3U (zostaw najlepszą jakość / PL)
            </label>
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={m3uCleanTitles}
                onChange={(e) => setM3uCleanTitles(e.target.checked)}
                className="rounded border-[#1D2E4E] bg-[#060A12] text-[#2563EB]"
              />
              Czyste tytuły filmów bez dopisków (bez 1080p, WEB-DL, [LEKTOR])
            </label>
          </div>
          <button
            type="button"
            disabled={refreshingPosters || !status?.configured}
            onClick={() => void handleRefreshPosters()}
            className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] disabled:opacity-50 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5"
          >
            <ImageIcon className={`w-3.5 h-3.5 text-[#60A5FA] ${refreshingPosters ? 'animate-pulse' : ''}`} />
            {refreshingPosters ? 'Szukam plakatów...' : 'Odśwież plakaty'}
          </button>
        </div>

        <p className="text-[11px] text-slate-500">
          Aby pobrać gotowy link M3U dla wybranej kategorii, kliknij <strong className="text-slate-300">Generuj link TorBox</strong> przy wybranym koncie poniżej.
        </p>
      </section>

      {/* Global TorBox M3U list lock timer */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5] flex items-center gap-2">
              {listLock?.isLocked ||
              (listLock?.expiresAt && Date.parse(listLock.expiresAt) <= lockTickMs) ? (
                <Lock className="w-4 h-4 text-red-400" />
              ) : (
                <Unlock className="w-4 h-4 text-emerald-400" />
              )}
              Blokada czasowa listy M3U TorBox
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Ustaw czas działania listy M3U i odtwarzania — po upływie czasu lista zablokuje się automatycznie.
            </p>
          </div>
          <div className="text-xs font-semibold shrink-0">
            {listLock?.isLocked ? (
              <span className="text-red-400">Zablokowana ręcznie</span>
            ) : listLock?.expiresAt ? (
              Date.parse(listLock.expiresAt) <= lockTickMs ? (
                <span className="text-red-400">Zablokowana po czasie</span>
              ) : (
                <span className="text-emerald-400 font-mono">
                  Pozostało: {formatRemainingShort(listLock.expiresAt, lockTickMs)}
                </span>
              )
            ) : (
              <span className="text-emerald-400">Aktywna bez limitu czasu</span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {[
            { label: '+15 min', mins: 15 },
            { label: '+30 min', mins: 30 },
            { label: '+1 godz.', mins: 60 },
            { label: '+6 godz.', mins: 360 },
            { label: '+24 godz.', mins: 1440 },
            { label: '+7 dni', mins: 7 * 1440 },
            { label: '+30 dni', mins: 30 * 1440 },
          ].map((preset) => (
            <button
              key={preset.mins}
              type="button"
              disabled={lockBusy}
              onClick={() =>
                void handleLockAction({ action: 'add_duration', durationMinutes: preset.mins })
              }
              className="min-h-[36px] px-3 rounded-lg border border-[#1D2E4E] bg-[#060A12] hover:bg-[#101A2E] disabled:opacity-50 text-xs font-medium text-slate-200"
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-2 border-t border-[#1D2E4E]">
          <input
            type="datetime-local"
            value={lockDateInput}
            onChange={(e) => setLockDateInput(e.target.value)}
            aria-label="Data automatycznej blokady listy TorBox"
            className="min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
          />
          <button
            type="button"
            disabled={lockBusy || !lockDateInput}
            onClick={() =>
              void handleLockAction({
                action: 'set_expires_at',
                expiresAt: new Date(lockDateInput).toISOString(),
              })
            }
            className="min-h-[38px] px-3.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-xs font-semibold text-white"
          >
            Ustaw termin blokady
          </button>
          <button
            type="button"
            disabled={lockBusy}
            onClick={() => void handleLockAction({ action: 'lock' })}
            className="min-h-[38px] px-3.5 rounded-lg bg-red-950/60 border border-red-800/70 hover:bg-red-950/90 disabled:opacity-50 text-xs font-semibold text-red-200 inline-flex items-center justify-center gap-1.5"
          >
            <Lock className="w-3.5 h-3.5" />
            Zablokuj teraz
          </button>
          <button
            type="button"
            disabled={lockBusy}
            onClick={() => void handleLockAction({ action: 'unlock' })}
            className="min-h-[38px] px-3.5 rounded-lg border border-emerald-800/70 bg-emerald-950/40 hover:bg-emerald-950/70 disabled:opacity-50 text-xs font-semibold text-emerald-200 inline-flex items-center justify-center gap-1.5"
          >
            <Unlock className="w-3.5 h-3.5" />
            Odblokuj
          </button>
          {listLock?.expiresAt && (
            <button
              type="button"
              disabled={lockBusy}
              onClick={() => void handleLockAction({ action: 'clear_timer' })}
              className="min-h-[38px] px-3 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] disabled:opacity-50 text-xs text-slate-300"
            >
              Usuń limit
            </button>
          )}
        </div>
        {listLock?.expiresAt && (
          <div className="text-[11px] text-slate-400">
            Automatyczna blokada: <strong className="text-slate-200">{formatDateTimePl(listLock.expiresAt)}</strong>
          </div>
        )}
      </section>

      {/* Duplicate movies cleanup */}
      {status?.configured && (
        <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#1D2E4E] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#E6ECF5]">
                Powtarzające się filmy i seriale ({dupCount})
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {dupCount > 0
                  ? `Wykryto ${dupGroups.length} grup duplikatów (do odzyskania ok. ${formatBytes(dupBytes)}). Zachowujemy najlepszą wersję (PL + najwyższa jakość).`
                  : 'Brak wykrytych duplikatów w chmurze TorBox.'}
              </p>
            </div>
            {dupCount > 0 &&
              (!confirmCleanupDups ? (
                <button
                  type="button"
                  disabled={cleaningDups}
                  onClick={() => setConfirmCleanupDups(true)}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-red-950/60 border border-red-800/70 hover:bg-red-950/90 text-xs font-semibold text-red-200 inline-flex items-center gap-1.5 shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Usuń duplikaty ({dupCount})
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2 rounded-lg bg-red-950/40 border border-red-800/70 px-3 py-1.5">
                  <span className="text-xs text-red-200">Usunąć {dupCount} kopii z TorBox?</span>
                  <button
                    type="button"
                    disabled={cleaningDups}
                    onClick={() => void handleCleanupAllDuplicates()}
                    className="min-h-[30px] px-2.5 rounded bg-red-600 hover:bg-red-500 text-[11px] font-semibold text-white"
                  >
                    {cleaningDups ? 'Usuwanie...' : 'Tak, usuń'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmCleanupDups(false)}
                    className="min-h-[30px] px-2.5 rounded border border-[#1D2E4E] text-[11px] text-slate-200"
                  >
                    Anuluj
                  </button>
                </div>
              ))}
          </div>
          {dupGroups.length > 0 && (
            <div className="divide-y divide-[#1D2E4E] max-h-80 overflow-y-auto">
              {dupGroups.slice(0, 30).map((grp) => (
                <div key={grp.key} className="px-5 py-3 space-y-1.5 text-xs">
                  <div className="font-semibold text-[#E6ECF5] break-all">{grp.displayTitle}</div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-emerald-300">
                    <span className="px-1.5 py-0.5 rounded bg-emerald-950/70 border border-emerald-700/70 font-semibold">
                      ZOSTAJE
                    </span>
                    <span className="truncate max-w-md">{grp.keep.name}</span>
                    <span className="font-mono text-slate-400">
                      ({grp.keep.polishLabel}, {grp.keep.qualityLabel}, {formatBytes(grp.keep.sizeBytes)})
                    </span>
                  </div>
                  {grp.duplicates.map((dup) => (
                    <div key={dup.id} className="flex flex-wrap items-center gap-2 text-[11px] text-red-300">
                      <span className="px-1.5 py-0.5 rounded bg-red-950/70 border border-red-800/70 font-semibold">
                        DUPLIKAT
                      </span>
                      <span className="truncate max-w-md">{dup.name}</span>
                      <span className="font-mono text-slate-400">
                        ({dup.polishLabel}, {dup.qualityLabel}, {formatBytes(dup.sizeBytes)})
                      </span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Unified Search (Library + External with PL priority) */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E]">
          <h2 className="text-sm font-semibold text-[#E6ECF5] flex items-center gap-2">
            <Search className="w-4 h-4 text-[#60A5FA]" />
            Szukaj filmów i seriali (biblioteka + poza nią)
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Wpisz tytuł lub ID IMDb (np. <span className="font-mono text-[#93C5FD]">tt0133093</span>). Wyniki są sortowane w kolejności: <span className="text-emerald-400">Lektor PL</span>, <span className="text-sky-400">Dubbing PL</span>, <span className="text-amber-300">Napisy PL</span>, pozostałe.
          </p>
        </div>

        <form onSubmit={(e) => void handleSearch(e)} className="p-5 space-y-3 bg-[#080F1D] border-b border-[#1D2E4E]">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-6 space-y-1">
              <label htmlFor="tb-search-q" className="block text-[11px] font-medium text-slate-300">
                Tytuł filmu/serialu lub ID IMDb
              </label>
              <input
                id="tb-search-q"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="np. Matrix albo tt0133093"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <div className="md:col-span-2 space-y-1">
              <label htmlFor="tb-search-type" className="block text-[11px] font-medium text-slate-300">
                Typ
              </label>
              <select
                id="tb-search-type"
                value={searchType}
                onChange={(e) => setSearchType(e.target.value as 'movie' | 'series')}
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5]"
              >
                <option value="movie">Film</option>
                <option value="series">Serial</option>
              </select>
            </div>

            {searchType === 'series' && (
              <>
                <div className="md:col-span-2 space-y-1">
                  <label htmlFor="tb-search-season" className="block text-[11px] font-medium text-slate-300">
                    Sezon
                  </label>
                  <input
                    id="tb-search-season"
                    type="number"
                    min={1}
                    max={99}
                    value={searchSeason}
                    onChange={(e) => setSearchSeason(e.target.value)}
                    placeholder="np. 1"
                    className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500"
                  />
                </div>
                <div className="md:col-span-2 space-y-1">
                  <label htmlFor="tb-search-ep" className="block text-[11px] font-medium text-slate-300">
                    Odcinek
                  </label>
                  <input
                    id="tb-search-ep"
                    type="number"
                    min={1}
                    max={999}
                    value={searchEpisode}
                    onChange={(e) => setSearchEpisode(e.target.value)}
                    placeholder="np. 1"
                    className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500"
                  />
                </div>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={searchPlOnly}
                onChange={(e) => setSearchPlOnly(e.target.checked)}
                className="rounded border-[#1D2E4E] bg-[#060A12] text-[#2563EB] focus:ring-[#2563EB]"
              />
              Pokaż tylko Lektor PL / Dubbing PL / Napisy PL
            </label>
            <button
              type="submit"
              disabled={searching || !status?.configured}
              className="min-h-[38px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Search className="w-3.5 h-3.5" />
              {searching ? 'Szukanie...' : 'Szukaj źródeł'}
            </button>
          </div>
        </form>

        {(searchDone || externalNote) && (
          <div className="p-5 space-y-5">
            {(resolvedTitle || resolvedImdbId) && (
              <div className="text-xs text-slate-400">
                Dopasowano:{' '}
                <span className="font-semibold text-[#E6ECF5]">{resolvedTitle || resolvedImdbId}</span>
                {resolvedImdbId && (
                  <span className="ml-2 font-mono text-[#93C5FD]">{resolvedImdbId}</span>
                )}
              </div>
            )}

            {externalNote && (
              <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] px-3.5 py-2.5 text-xs text-amber-300">
                {externalNote}
              </div>
            )}

            {/* Library matches */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[#E6ECF5]">
                Z Twojej chmury TorBox ({libraryMatches.length})
              </div>
              {libraryMatches.length === 0 ? (
                <p className="text-xs text-slate-500">Brak dopasowań w Twojej bibliotece TorBox.</p>
              ) : (
                <div className="divide-y divide-[#1D2E4E] rounded-lg border border-[#1D2E4E] overflow-hidden">
                  {libraryMatches.map((item) => (
                    <div key={item.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#080F1D]">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs font-medium text-[#E6ECF5] truncate" title={item.fileName}>
                          {item.fileName}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                          <span className={`font-semibold ${polishColorClass(item.polishTag)}`}>{item.polishLabel}</span>
                          <span>{item.qualityLabel}</span>
                          <span className="font-mono">{formatBytes(item.sizeBytes)}</span>
                          <span className="text-emerald-400">{item.ready ? 'Gotowy' : 'W kolejce'}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* External matches */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[#E6ECF5]">
                Poza biblioteką — TorBox Search API ({externalMatches.length})
              </div>
              {externalMatches.length === 0 ? (
                <p className="text-xs text-slate-500">
                  {searchPlOnly
                    ? 'Brak zewnętrznych źródeł z polskim lektorem lub napisami dla tego zapytania — spróbuj odznaczyć filtr PL.'
                    : 'Brak zewnętrznych źródeł dla tego zapytania.'}
                </p>
              ) : (
                <div className="divide-y divide-[#1D2E4E] rounded-lg border border-[#1D2E4E] overflow-hidden">
                  {externalMatches.map((item) => (
                    <div key={item.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#080F1D]">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs font-medium text-[#E6ECF5] break-all">
                          {item.title}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                          <span className={`font-semibold ${polishColorClass(item.polishTag)}`}>{item.polishLabel}</span>
                          <span>{item.qualityLabel}</span>
                          <span className="font-mono">{formatBytes(item.sizeBytes)}</span>
                          <span className={item.cached ? 'text-emerald-400 font-medium' : 'text-slate-400'}>
                            {item.cached ? 'Cache (natychmiast)' : 'Nie w cache'}
                          </span>
                          {item.seeders !== null && <span>Seed: {item.seeders}</span>}
                          {item.tracker && <span>{item.tracker}</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={addingHash === item.hash}
                        onClick={() => void handleAddCandidateToCloud(item)}
                        className="min-h-[34px] px-3 py-1 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {addingHash === item.hash ? 'Dodawanie...' : 'Dodaj do chmury'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Cloud Library + Add Magnet */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5]">
              Twoja chmura TorBox ({libraryTotal})
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Wykryto pozycji z polskim lektorem, dubbingiem lub napisami: <span className="text-emerald-400 font-semibold">{libraryPlCount}</span>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none mr-2">
              <input
                type="checkbox"
                checked={libPlOnly}
                onChange={(e) => setLibPlOnly(e.target.checked)}
                className="rounded border-[#1D2E4E] bg-[#060A12] text-[#2563EB]"
              />
              Tylko PL
            </label>
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={libSearch}
                onChange={(e) => setLibSearch(e.target.value)}
                placeholder="Filtruj pliki..."
                className="w-full min-h-[34px] pl-9 pr-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
          </div>
        </div>

        {/* Add magnet */}
        <form onSubmit={(e) => void handleAddMagnet(e)} className="p-4 sm:px-5 border-b border-[#1D2E4E] bg-[#080F1D] space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-7">
              <input
                type="text"
                value={magnetInput}
                onChange={(e) => setMagnetInput(e.target.value)}
                placeholder="Wklej link magnet:?xt=urn:btih:..."
                aria-label="Link magnet"
                className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            <div className="md:col-span-3">
              <input
                type="text"
                maxLength={180}
                value={magnetName}
                onChange={(e) => setMagnetName(e.target.value)}
                placeholder="Własna nazwa (opcjonalnie)"
                aria-label="Nazwa torrenta"
                className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={addingMagnet || !status?.configured}
                className="w-full min-h-[36px] px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <Magnet className="w-3.5 h-3.5" />
                {addingMagnet ? 'Dodawanie...' : 'Dodaj'}
              </button>
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlyIfCached}
              onChange={(e) => setOnlyIfCached(e.target.checked)}
              className="rounded border-[#1D2E4E] bg-[#060A12] text-[#2563EB]"
            />
            Dodaj tylko jeśli jest już w cache TorBox (natychmiastowy dostęp)
          </label>
        </form>

        {filteredLibrary.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-500">
            {!status?.configured
              ? 'Podłącz klucz TORBOX_API_KEY na serwerze, aby wyświetlić zawartość chmury.'
              : 'Brak plików pasujących do wybranego filtra.'}
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {filteredLibrary.slice(0, 60).map((item) => (
              <div
                key={item.id}
                className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="text-xs font-semibold text-[#E6ECF5] break-words">
                    {item.displayTitle || item.name}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                    <span className={`font-semibold ${polishColorClass(item.polishTag)}`}>{item.polishLabel}</span>
                    <span>{item.qualityLabel}</span>
                    <span className="font-mono">{formatBytes(item.sizeBytes)}</span>
                    <span>Plików wideo: {item.videoFiles.length}</span>
                    {item.hasPolishSubtitleFile && <span className="text-amber-300">Napisy PL w paczce</span>}
                    <span className={item.downloadFinished ? 'text-emerald-400' : 'text-amber-300'}>
                      {item.downloadFinished ? 'Gotowy' : `Pobieranie ${Math.round(item.progress * 100)}%`}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setTorrentToDelete(item)}
                  aria-label={`Usuń ${item.name}`}
                  className="min-h-[34px] px-3 py-1 rounded-lg border border-red-900/60 hover:bg-red-950/50 text-xs font-medium text-red-300 inline-flex items-center gap-1.5 shrink-0 self-start sm:self-center"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Usuń
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Install links per account */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5]">
              Linki dodatku TorBox dla Nuvio TV
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              W Nuvio TV otwórz dowolny film z TMDB (PL) lub Cinemeta — dodatek automatycznie wyszuka źródła w Twojej chmurze oraz poza nią z priorytetem na Lektor i Napisy PL.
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
            Brak kont subskrypcyjnych. Dodaj konto, aby wygenerować link instalacyjny TorBox.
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
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {[
                    { label: '+1 godz.', hours: 1 },
                    { label: '+24 godz.', hours: 24 },
                    { label: '+7 dni', hours: 168 },
                  ].map((opt) => (
                    <button
                      key={opt.hours}
                      type="button"
                      disabled={accountActionBusyId === item.accountRefId}
                      onClick={() => void handleQuickAccountTime(item, opt.hours)}
                      className="min-h-[34px] px-2.5 rounded-lg border border-[#1D2E4E] bg-[#060A12] hover:bg-[#101A2E] disabled:opacity-50 text-[11px] font-medium text-slate-200"
                    >
                      {opt.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={accountActionBusyId === item.accountRefId}
                    onClick={() => void handleQuickAccountLock(item)}
                    className={`min-h-[34px] px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 disabled:opacity-50 ${
                      item.accountStatus === 'active'
                        ? 'border-red-800/70 bg-red-950/50 text-red-200 hover:bg-red-950/80'
                        : 'border-emerald-800/70 bg-emerald-950/50 text-emerald-200 hover:bg-emerald-950/80'
                    }`}
                  >
                    {item.accountStatus === 'active' ? (
                      <>
                        <Lock className="w-3 h-3" />
                        Zablokuj
                      </>
                    ) : (
                      <>
                        <Unlock className="w-3 h-3" />
                        Odblokuj
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={busyAccountId === item.accountRefId}
                    onClick={() => void handleGenerateTorboxLink(item)}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    {busyAccountId === item.accountRefId ? 'Generowanie...' : 'Generuj link TorBox'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Generated link modal */}
      {generatedModal && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="torbox-generated-title"
        >
          <div className="w-full max-w-xl bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 id="torbox-generated-title" className="text-base font-semibold text-[#E6ECF5]">
                Link TorBox gotowy: {generatedModal.login}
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
              W Nuvio TV wejdź w <span className="font-semibold">Ustawienia → Dodatki</span> i wklej poniższy adres <span className="font-mono">manifest.json</span>. Twój klucz TorBox zostaje wyłącznie na serwerze i nie jest widoczny w linku.
            </p>

            <div>
              <div className="text-[11px] font-medium text-slate-300 mb-1.5">
                Dodatek TorBox (Chmura + wyszukiwanie PL)
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                  {generatedModal.torboxManifestUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyUrl(generatedModal.torboxManifestUrl, 'link TorBox (manifest.json)')}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center justify-center gap-1.5 shrink-0"
                >
                  {copiedUrl === generatedModal.torboxManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedUrl === generatedModal.torboxManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                </button>
              </div>
            </div>

            {generatedModal.torboxM3uUrl && (
              <div>
                <div className="text-[11px] font-medium text-slate-300 mb-1.5">
                  Playlista M3U TorBox ({m3uCategory === 'all' ? 'Filmy, Seriale, Inne' : m3uCategory})
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                  <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                    {generatedModal.torboxM3uUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyUrl(generatedModal.torboxM3uUrl!, 'link playlisty M3U TorBox')
                    }
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                  >
                    {copiedUrl === generatedModal.torboxM3uUrl ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedUrl === generatedModal.torboxM3uUrl ? 'Skopiowano' : 'Kopiuj M3U'}
                  </button>
                </div>
              </div>
            )}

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

      {/* Manifest preview modal */}
      {previewManifestJson && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="torbox-preview-title"
        >
          <div className="w-full max-w-2xl max-h-[85vh] bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <h3 id="torbox-preview-title" className="text-base font-semibold text-[#E6ECF5]">
                Podgląd manifestu TorBox (PL)
              </h3>
              <button
                type="button"
                onClick={() => setPreviewManifestJson(null)}
                aria-label="Zamknij"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <pre className="flex-1 overflow-auto rounded-lg bg-[#060A12] border border-[#1D2E4E] p-4 font-mono text-xs text-slate-300 leading-relaxed">
              {previewManifestJson}
            </pre>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setPreviewManifestJson(null)}
                className="min-h-[38px] px-4 py-1.5 rounded-lg border border-[#1D2E4E] text-xs font-medium text-slate-200 hover:bg-[#101A2E]"
              >
                Zamknij
              </button>
            </div>
          </div>
        </div>
      )}

      {torrentToDelete && (
        <ConfirmDialog
          title="Usunąć pozycję z chmury TorBox?"
          description={`Pozycja „${torrentToDelete.name}” zostanie usunięta z Twojego konta TorBox.`}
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
