import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  FileJson,
  FileText,
  Link2,
  ListPlus,
  Plus,
  Power,
  RefreshCw,
  Search,
  Server,
  Star,
  Trash2,
  Tv,
  Upload,
  X,
} from 'lucide-react';
import type { AddonLinkInfo, IptvChannel, IptvEpgStatus, IptvPlaylist, IptvSummary } from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl } from '../../lib/format';
import { StatusText } from '../StatusText';
import { ConfirmDialog } from '../ConfirmDialog';

interface IptvViewProps {
  onCreateAccount: () => void;
  onToast: (message: string, tone?: 'info' | 'error') => void;
}

type PlaylistSourceMode = 'm3u_url' | 'xtream' | 'm3u_text' | 'manual';

const CHANNEL_PAGE_SIZE = 50;

function ChannelLogo({ logoUrl, name }: { logoUrl: string; name: string }) {
  const [failed, setFailed] = useState(false);

  if (!logoUrl || failed) {
    return (
      <div className="w-10 h-10 rounded-lg bg-[#101A2E] border border-[#1D2E4E] flex items-center justify-center text-slate-500 shrink-0">
        <Tv className="w-4 h-4" />
      </div>
    );
  }

  return (
    <img
      src={logoUrl}
      alt={name}
      loading="lazy"
      onError={() => setFailed(true)}
      className="w-10 h-10 rounded-lg bg-[#060A12] border border-[#1D2E4E] object-contain p-1 shrink-0"
    />
  );
}

export function IptvView({ onCreateAccount, onToast }: IptvViewProps) {
  const [playlists, setPlaylists] = useState<IptvPlaylist[]>([]);
  const [summary, setSummary] = useState<IptvSummary>({
    totalPlaylists: 0,
    enabledPlaylists: 0,
    totalChannels: 0,
    enabledChannels: 0,
    groups: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyPlaylistId, setBusyPlaylistId] = useState<string | null>(null);
  const [deletePlaylistTarget, setDeletePlaylistTarget] = useState<IptvPlaylist | null>(null);

  // Add playlist form
  const [sourceMode, setSourceMode] = useState<PlaylistSourceMode>('m3u_url');
  const [playlistName, setPlaylistName] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [m3uContent, setM3uContent] = useState('');
  const [epgUrl, setEpgUrl] = useState('');
  const [xtreamServerUrl, setXtreamServerUrl] = useState('');
  const [xtreamUsername, setXtreamUsername] = useState('');
  const [xtreamPassword, setXtreamPassword] = useState('');
  const [xtreamOutput, setXtreamOutput] = useState<'ts' | 'm3u8'>('ts');
  const [showXtreamPassword, setShowXtreamPassword] = useState(false);
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);

  // Channel browser
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [channels, setChannels] = useState<IptvChannel[]>([]);
  const [channelsTotal, setChannelsTotal] = useState(0);
  const [channelGroups, setChannelGroups] = useState<Array<{ name: string; count: number }>>([]);
  const [channelsLoading, setChannelsLoading] = useState(false);
  const [channelSearch, setChannelSearch] = useState('');
  const [channelGroup, setChannelGroup] = useState('all');
  const [channelOffset, setChannelOffset] = useState(0);
  const [busyChannelId, setBusyChannelId] = useState<string | null>(null);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(() => new Set());
  const [deleteChannelTarget, setDeleteChannelTarget] = useState<IptvChannel | null>(null);

  // Add channel form
  const [showAddChannel, setShowAddChannel] = useState(false);
  const [newChName, setNewChName] = useState('');
  const [newChGroup, setNewChGroup] = useState('Ogólne');
  const [newChLogo, setNewChLogo] = useState('');
  const [newChTvgId, setNewChTvgId] = useState('');
  const [newChStreamUrl, setNewChStreamUrl] = useState('');
  const [addingChannel, setAddingChannel] = useState(false);

  // Edit channel modal
  const [editChannel, setEditChannel] = useState<IptvChannel | null>(null);
  const [editChName, setEditChName] = useState('');
  const [editChGroup, setEditChGroup] = useState('');
  const [editChLogo, setEditChLogo] = useState('');
  const [editChTvgId, setEditChTvgId] = useState('');
  const [editChStreamUrl, setEditChStreamUrl] = useState('');
  const [savingChannel, setSavingChannel] = useState(false);

  // Account addon links (for Nuvio TV IPTV installation)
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

  const [epgStatuses, setEpgStatuses] = useState<IptvEpgStatus[]>([]);
  const [epgModalPlaylist, setEpgModalPlaylist] = useState<IptvPlaylist | null>(null);
  const [epgInputUrl, setEpgInputUrl] = useState('');
  const [savingEpg, setSavingEpg] = useState(false);
  const [syncingEpgId, setSyncingEpgId] = useState<string | null>(null);

  const [generatedModal, setGeneratedModal] = useState<{
    login: string;
    accountId: string;
    iptvManifestUrl: string;
    iptvM3uUrl: string;
    iptvEpgUrl: string;
    vodManifestUrl: string;
    statusManifestUrl: string;
    xtream?: {
      serverUrl: string;
      username: string;
      password: string;
      xmltvUrl: string;
      m3uUrl: string;
    };
    isPrivatePreviewHost: boolean;
  } | null>(null);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewModal, setPreviewModal] = useState<{
    tab: 'tv' | 'json';
    manifestJson: string;
    totalChannels: number;
    effectiveBaseUrl: string;
    sampleChannels: Array<{ id: string; name: string; groupTitle: string; logoUrl: string }>;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [iptvRes, linksRes, epgRes, favRes] = await Promise.all([
        api.getIptvPlaylists(),
        api.getAddonLinks(),
        api.getIptvEpgStatus().catch(() => ({ statuses: [], serverTime: '' })),
        api.getIptvFavorites().catch(() => ({ favorites: [] })),
      ]);
      setPlaylists(iptvRes.playlists);
      setSummary(iptvRes.summary);
      setEpgStatuses(epgRes.statuses);
      setFavoriteIds(new Set(favRes.favorites.map((f) => f.channelId)));
      setLinks(linksRes.links);
      setEffectiveBaseUrl(linksRes.effectiveBaseUrl);
      setSavedPublicUrl(linksRes.savedPublicUrl ?? linksRes.envPublicUrl ?? null);
      setIsPrivatePreviewHost(linksRes.isPrivatePreviewHost);
      setSelectedPlaylistId((prev) => {
        if (prev && iptvRes.playlists.some((p) => p.id === prev)) return prev;
        return iptvRes.playlists[0]?.id ?? null;
      });
      void api
        .checkAddonPublicUrl()
        .then((check) => setPublicUrlCheck(check))
        .catch(() => setPublicUrlCheck(null));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać danych IPTV.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const loadChannels = useCallback(
    async (playlistId: string, search: string, group: string, offset: number) => {
      setChannelsLoading(true);
      try {
        const res = await api.getIptvChannels(playlistId, {
          search: search.trim(),
          group,
          limit: CHANNEL_PAGE_SIZE,
          offset,
        });
        setChannels(res.channels);
        setChannelsTotal(res.total);
        setChannelGroups(res.groups);
      } catch (err) {
        onToast(err instanceof ApiError ? err.message : 'Nie udało się pobrać kanałów.', 'error');
      } finally {
        setChannelsLoading(false);
      }
    },
    [onToast],
  );

  useEffect(() => {
    if (!selectedPlaylistId) {
      setChannels([]);
      setChannelsTotal(0);
      setChannelGroups([]);
      return;
    }
    const timer = setTimeout(() => {
      void loadChannels(selectedPlaylistId, channelSearch, channelGroup, channelOffset);
    }, 150);
    return () => clearTimeout(timer);
  }, [selectedPlaylistId, channelSearch, channelGroup, channelOffset, loadChannels]);

  const selectedPlaylist = playlists.find((p) => p.id === selectedPlaylistId) ?? null;

  async function handleCreatePlaylist(event: FormEvent) {
    event.preventDefault();
    setCreatingPlaylist(true);
    try {
      const payload = {
        name: playlistName.trim(),
        sourceType: sourceMode,
        sourceUrl: sourceMode === 'm3u_url' ? sourceUrl.trim() : undefined,
        m3uContent: sourceMode === 'm3u_text' ? m3uContent : undefined,
        epgUrl: epgUrl.trim() || undefined,
        xtreamServerUrl: sourceMode === 'xtream' ? xtreamServerUrl.trim() : undefined,
        xtreamUsername: sourceMode === 'xtream' ? xtreamUsername.trim() : undefined,
        xtreamPassword: sourceMode === 'xtream' ? xtreamPassword : undefined,
        xtreamOutput: sourceMode === 'xtream' ? xtreamOutput : undefined,
        isEnabled: true,
      };
      const res = await api.createIptvPlaylist(payload);
      setPlaylistName('');
      setSourceUrl('');
      setM3uContent('');
      setEpgUrl('');
      setXtreamServerUrl('');
      setXtreamUsername('');
      setXtreamPassword('');
      setShowXtreamPassword(false);
      setSelectedPlaylistId(res.playlist.id);
      setChannelOffset(0);
      setChannelGroup('all');
      setChannelSearch('');
      setShowAddChannel(sourceMode === 'manual');
      onToast(
        sourceMode === 'manual'
          ? `Utworzono ręczną playlistę „${res.playlist.name}”. Dodaj pierwsze kanały poniżej.`
          : `Dodano playlistę „${res.playlist.name}” (${res.importedChannels} kanałów).`,
      );
      await loadData();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się dodać playlisty IPTV.', 'error');
    } finally {
      setCreatingPlaylist(false);
    }
  }

  async function handleSyncPlaylist(playlist: IptvPlaylist) {
    setBusyPlaylistId(playlist.id);
    try {
      const res = await api.syncIptvPlaylist(playlist.id);
      onToast(`Zsynchronizowano „${playlist.name}” (${res.syncedChannels} kanałów).`);
      await loadData();
      if (selectedPlaylistId === playlist.id) {
        await loadChannels(playlist.id, channelSearch, channelGroup, 0);
        setChannelOffset(0);
      }
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Synchronizacja playlisty nie powiodła się.', 'error');
      await loadData();
    } finally {
      setBusyPlaylistId(null);
    }
  }

  async function handleTogglePlaylist(playlist: IptvPlaylist) {
    setBusyPlaylistId(playlist.id);
    try {
      await api.updateIptvPlaylist(playlist.id, { isEnabled: !playlist.isEnabled });
      onToast(playlist.isEnabled ? `Wyłączono playlistę „${playlist.name}”.` : `Włączono playlistę „${playlist.name}”.`);
      await loadData();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zmienić stanu playlisty.', 'error');
    } finally {
      setBusyPlaylistId(null);
    }
  }

  async function handleConfirmDeletePlaylist() {
    if (!deletePlaylistTarget) return;
    setBusyPlaylistId(deletePlaylistTarget.id);
    try {
      await api.deleteIptvPlaylist(deletePlaylistTarget.id);
      onToast(`Usunięto playlistę „${deletePlaylistTarget.name}”.`);
      if (selectedPlaylistId === deletePlaylistTarget.id) {
        setSelectedPlaylistId(null);
      }
      setDeletePlaylistTarget(null);
      await loadData();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się usunąć playlisty.', 'error');
    } finally {
      setBusyPlaylistId(null);
    }
  }

  async function handleAddChannel(event: FormEvent) {
    event.preventDefault();
    if (!selectedPlaylistId) return;
    setAddingChannel(true);
    try {
      const res = await api.createIptvChannel(selectedPlaylistId, {
        name: newChName.trim(),
        groupTitle: newChGroup.trim() || 'Ogólne',
        logoUrl: newChLogo.trim() || undefined,
        tvgId: newChTvgId.trim() || undefined,
        streamUrl: newChStreamUrl.trim(),
        isEnabled: true,
      });
      setNewChName('');
      setNewChLogo('');
      setNewChTvgId('');
      setNewChStreamUrl('');
      setShowAddChannel(false);
      onToast(`Dodano kanał „${res.channel.name}”.`);
      await Promise.all([
        loadData(),
        loadChannels(selectedPlaylistId, channelSearch, channelGroup, channelOffset),
      ]);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się dodać kanału.', 'error');
    } finally {
      setAddingChannel(false);
    }
  }

  function openEditChannel(channel: IptvChannel) {
    setEditChannel(channel);
    setEditChName(channel.name);
    setEditChGroup(channel.groupTitle);
    setEditChLogo(channel.logoUrl);
    setEditChTvgId(channel.tvgId);
    setEditChStreamUrl(channel.streamUrl);
  }

  async function handleSaveChannel(event: FormEvent) {
    event.preventDefault();
    if (!editChannel || !selectedPlaylistId) return;
    setSavingChannel(true);
    try {
      await api.updateIptvChannel(editChannel.id, {
        name: editChName.trim(),
        groupTitle: editChGroup.trim() || 'Ogólne',
        logoUrl: editChLogo.trim(),
        tvgId: editChTvgId.trim(),
        streamUrl: editChStreamUrl.trim(),
      });
      onToast(`Zaktualizowano kanał „${editChName.trim()}”.`);
      setEditChannel(null);
      await Promise.all([
        loadData(),
        loadChannels(selectedPlaylistId, channelSearch, channelGroup, channelOffset),
      ]);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zapisać zmian kanału.', 'error');
    } finally {
      setSavingChannel(false);
    }
  }

  async function handleToggleChannel(channel: IptvChannel) {
    if (!selectedPlaylistId) return;
    setBusyChannelId(channel.id);
    try {
      await api.updateIptvChannel(channel.id, { isEnabled: !channel.isEnabled });
      onToast(channel.isEnabled ? `Ukryto kanał „${channel.name}”.` : `Włączono kanał „${channel.name}”.`);
      await Promise.all([
        loadData(),
        loadChannels(selectedPlaylistId, channelSearch, channelGroup, channelOffset),
      ]);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zaktualizować kanału.', 'error');
    } finally {
      setBusyChannelId(null);
    }
  }

  async function handleToggleFavorite(channel: IptvChannel) {
    setBusyChannelId(channel.id);
    try {
      const res = await api.toggleIptvFavorite(channel.id);
      setFavoriteIds((prev) => {
        const next = new Set(prev);
        if (res.isFavorite) next.add(channel.id);
        else next.delete(channel.id);
        return next;
      });
      onToast(
        res.isFavorite
          ? `Dodano „${channel.name}” do ulubionych kanałów.`
          : `Usunięto „${channel.name}” z ulubionych kanałów.`,
      );
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zmienić ulubionego kanału.', 'error');
    } finally {
      setBusyChannelId(null);
    }
  }

  async function handleConfirmDeleteChannel() {
    if (!deleteChannelTarget || !selectedPlaylistId) return;
    setBusyChannelId(deleteChannelTarget.id);
    try {
      await api.deleteIptvChannel(deleteChannelTarget.id);
      onToast(`Usunięto kanał „${deleteChannelTarget.name}”.`);
      setDeleteChannelTarget(null);
      const nextOffset = channels.length === 1 && channelOffset > 0 ? Math.max(0, channelOffset - CHANNEL_PAGE_SIZE) : channelOffset;
      setChannelOffset(nextOffset);
      await Promise.all([
        loadData(),
        loadChannels(selectedPlaylistId, channelSearch, channelGroup, nextOffset),
      ]);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się usunąć kanału.', 'error');
    } finally {
      setBusyChannelId(null);
    }
  }

  async function handleGenerateIptvLink(item: AddonLinkInfo) {
    setBusyAccountId(item.accountRefId);
    try {
      const res = await api.generateAddonLink(item.accountRefId, savedPublicUrl || undefined);
      const base = res.effectiveBaseUrl.replace(/\/+$/, '');
      const fallbackIptv = res.manifestUrl.replace(/\/manifest\.json$/, '/iptv/manifest.json');
      const fallbackM3u = res.manifestUrl.replace(/\/manifest\.json$/, '/iptv/playlist.m3u');
      const fallbackEpg = res.manifestUrl.replace(/\/manifest\.json$/, '/iptv/epg.xml');
      const fallbackVod = res.manifestUrl.replace(/\/manifest\.json$/, '/vod/manifest.json');
      setGeneratedModal({
        login: res.accountLogin,
        accountId: res.accountId,
        iptvManifestUrl: res.iptvManifestUrl || (fallbackIptv.startsWith('http') ? fallbackIptv : `${base}/addon/iptv/manifest.json`),
        iptvM3uUrl: res.iptvM3uUrl || (fallbackM3u.startsWith('http') ? fallbackM3u : `${base}/addon/iptv/playlist.m3u`),
        iptvEpgUrl: res.iptvEpgUrl || (fallbackEpg.startsWith('http') ? fallbackEpg : `${base}/addon/iptv/epg.xml`),
        vodManifestUrl: res.vodManifestUrl || (fallbackVod.startsWith('http') ? fallbackVod : `${base}/addon/vod/manifest.json`),
        statusManifestUrl: res.manifestUrl,
        xtream: res.xtream,
        isPrivatePreviewHost: res.isPrivatePreviewHost,
      });
      setCopiedUrl(null);
      await loadData();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się wygenerować linku IPTV.', 'error');
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handleSaveEpg(event: FormEvent) {
    event.preventDefault();
    if (!epgModalPlaylist) return;
    setSavingEpg(true);
    try {
      const trimmed = epgInputUrl.trim();
      await api.updateIptvPlaylist(epgModalPlaylist.id, { epgUrl: trimmed });
      setEpgModalPlaylist(null);
      await loadData();
      if (trimmed) {
        onToast('Zapisano adres EPG. Trwa pobieranie programu TV...', 'info');
        setSyncingEpgId(epgModalPlaylist.id);
        try {
          const synced = await api.syncIptvEpg(epgModalPlaylist.id);
          onToast(`EPG gotowe: dopasowano ${synced.matchedChannels} / ${synced.totalChannels} kanałów.`, 'info');
          await loadData();
          if (selectedPlaylistId === epgModalPlaylist.id) {
            await loadChannels(selectedPlaylistId, channelSearch, channelGroup, channelOffset);
          }
        } catch (syncErr) {
          onToast(syncErr instanceof ApiError ? syncErr.message : 'Nie udało się pobrać pliku EPG.', 'error');
        } finally {
          setSyncingEpgId(null);
        }
      } else {
        onToast('Usunięto adres EPG dla tej playlisty.', 'info');
      }
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zapisać adresu EPG.', 'error');
    } finally {
      setSavingEpg(false);
    }
  }

  async function handleSyncEpg(pl: IptvPlaylist) {
    setSyncingEpgId(pl.id);
    try {
      const synced = await api.syncIptvEpg(pl.id);
      onToast(`Odświeżono EPG: dopasowano ${synced.matchedChannels} / ${synced.totalChannels} kanałów.`, 'info');
      await loadData();
      if (selectedPlaylistId === pl.id) {
        await loadChannels(selectedPlaylistId, channelSearch, channelGroup, channelOffset);
      }
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się odświeżyć EPG.', 'error');
    } finally {
      setSyncingEpgId(null);
    }
  }

  async function handlePreviewManifest() {
    setPreviewLoading(true);
    try {
      const res = await api.previewIptvManifest();
      setPreviewModal({
        tab: 'tv',
        manifestJson: JSON.stringify(res.manifest, null, 2),
        totalChannels: res.totalChannels,
        effectiveBaseUrl: res.effectiveBaseUrl,
        sampleChannels: res.sampleChannels,
      });
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się pobrać podglądu manifestu IPTV.', 'error');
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

  const pageStart = channelsTotal === 0 ? 0 : channelOffset + 1;
  const pageEnd = Math.min(channelOffset + CHANNEL_PAGE_SIZE, channelsTotal);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
            Telewizja IPTV dla Nuvio TV
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Importuj playlisty M3U, zarządzaj kanałami i udostępniaj dodatek TV powiązany z czasem abonamentu konta.
          </p>
        </div>
        <button
          type="button"
          disabled={previewLoading}
          onClick={() => void handlePreviewManifest()}
          className="min-h-[40px] px-4 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-semibold text-slate-200 inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-60"
        >
          <Tv className="w-4 h-4 text-[#60A5FA]" />
          {previewLoading ? 'Ładowanie...' : 'Podgląd manifestu'}
        </button>
      </div>

      {/* Compact Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] px-5 py-4">
          <div className="text-xs text-slate-400">Playlisty</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-[#E6ECF5]">
              {summary.totalPlaylists}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              ({summary.enabledPlaylists} aktywnych)
            </span>
          </div>
        </div>
        <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] px-5 py-4">
          <div className="text-xs text-slate-400">Aktywne kanały</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-[#60A5FA]">
              {summary.enabledChannels}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              z {summary.totalChannels} zapisanych
            </span>
          </div>
        </div>
        <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] px-5 py-4">
          <div className="text-xs text-slate-400">Kategorie</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-[#E6ECF5]">
              {summary.groups.length}
            </span>
            <span className="text-xs text-slate-500">grup tematycznych</span>
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Add Playlist Section */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5]">Dodaj playlistę IPTV</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Obsługuje listy M3U/M3U8 (HLS, MPEG-TS) oraz konta <span className="font-mono text-slate-300">Xtream Codes</span> z automatycznym EPG.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 bg-[#060A12] border border-[#1D2E4E] p-1 rounded-lg">
            {(
              [
                { id: 'm3u_url', label: 'Link M3U', icon: Link2 },
                { id: 'xtream', label: 'Xtream Codes', icon: Server },
                { id: 'm3u_text', label: 'Wklej M3U', icon: FileText },
                { id: 'manual', label: 'Ręczna lista', icon: ListPlus },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = sourceMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSourceMode(tab.id)}
                  className={`min-h-[34px] px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#2563EB] text-white'
                      : 'text-slate-400 hover:text-[#E6ECF5] hover:bg-[#101A2E]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <form onSubmit={handleCreatePlaylist} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label htmlFor="iptv-playlist-name" className="block text-xs font-medium text-slate-300 mb-1">
                Nazwa playlisty
              </label>
              <input
                id="iptv-playlist-name"
                type="text"
                required
                minLength={2}
                maxLength={100}
                value={playlistName}
                onChange={(e) => setPlaylistName(e.target.value)}
                placeholder="np. Polska TV HD"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            <div>
              <label htmlFor="iptv-epg-url" className="block text-xs font-medium text-slate-300 mb-1">
                Adres EPG (opcjonalnie)
              </label>
              <input
                id="iptv-epg-url"
                type="url"
                value={epgUrl}
                onChange={(e) => setEpgUrl(e.target.value)}
                placeholder="https://example.com/epg.xml"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
          </div>

          {sourceMode === 'm3u_url' && (
            <div>
              <label htmlFor="iptv-source-url" className="block text-xs font-medium text-slate-300 mb-1">
                Publiczny adres URL listy M3U / M3U8
              </label>
              <input
                id="iptv-source-url"
                type="url"
                required
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://dostawca.pl/playlist.m3u"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
          )}

          {sourceMode === 'xtream' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="iptv-xtream-server" className="block text-xs font-medium text-slate-300 mb-1">
                    Adres serwera Xtream Codes (Host / URL)
                  </label>
                  <input
                    id="iptv-xtream-server"
                    type="text"
                    required
                    value={xtreamServerUrl}
                    onChange={(e) => setXtreamServerUrl(e.target.value)}
                    placeholder="http://tv.dostawca.pl:8080"
                    autoComplete="off"
                    className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div>
                  <label htmlFor="iptv-xtream-output" className="block text-xs font-medium text-slate-300 mb-1">
                    Format strumienia
                  </label>
                  <select
                    id="iptv-xtream-output"
                    value={xtreamOutput}
                    onChange={(e) => setXtreamOutput(e.target.value === 'm3u8' ? 'm3u8' : 'ts')}
                    className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
                  >
                    <option value="ts">MPEG-TS (.ts) — zalecany</option>
                    <option value="m3u8">HLS (.m3u8)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="iptv-xtream-user" className="block text-xs font-medium text-slate-300 mb-1">
                    Login (Username)
                  </label>
                  <input
                    id="iptv-xtream-user"
                    type="text"
                    required
                    value={xtreamUsername}
                    onChange={(e) => setXtreamUsername(e.target.value)}
                    placeholder="np. user12345"
                    autoComplete="off"
                    className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div>
                  <label htmlFor="iptv-xtream-pass" className="block text-xs font-medium text-slate-300 mb-1">
                    Hasło (Password)
                  </label>
                  <div className="relative">
                    <input
                      id="iptv-xtream-pass"
                      type={showXtreamPassword ? 'text' : 'password'}
                      required
                      value={xtreamPassword}
                      onChange={(e) => setXtreamPassword(e.target.value)}
                      placeholder="Hasło do konta Xtream"
                      autoComplete="new-password"
                      className="w-full min-h-[38px] pl-3 pr-10 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowXtreamPassword((prev) => !prev)}
                      aria-label={showXtreamPassword ? 'Ukryj hasło' : 'Pokaż hasło'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-[#E6ECF5]"
                    >
                      {showXtreamPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </div>

              <p className="text-[11px] text-slate-500">
                Jeśli zostawisz pole EPG puste, panel automatycznie ustawi adres przewodnika <span className="font-mono">xmltv.php</span> z tego samego serwera Xtream. Hasło jest ukrywane po zapisaniu.
              </p>
            </div>
          )}

          {sourceMode === 'm3u_text' && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="iptv-m3u-text" className="block text-xs font-medium text-slate-300">
                  Zawartość pliku M3U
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
                      if (file.size > 10 * 1024 * 1024) {
                        onToast('Plik M3U przekracza maksymalny rozmiar 10 MB.', 'error');
                        return;
                      }
                      void file
                        .text()
                        .then((text) => {
                          setM3uContent(text);
                          onToast(`Wczytano plik „${file.name}” (${Math.round(file.size / 1024)} KB).`);
                        })
                        .catch(() => {
                          onToast('Nie udało się odczytać wybranego pliku M3U.', 'error');
                        });
                    }}
                  />
                </label>
              </div>
              <textarea
                id="iptv-m3u-text"
                required
                rows={5}
                value={m3uContent}
                onChange={(e) => setM3uContent(e.target.value)}
                placeholder={`#EXTM3U\n#EXTINF:-1 tvg-logo="https://..." group-title="Informacje",TVP Info\nhttps://stream.example.com/live.m3u8`}
                className="w-full px-3 py-2.5 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
              />
              <p className="text-[11px] text-slate-500">
                Jeśli dostawca blokuje serwer kodem <strong>HTTP 403</strong>, pobierz plik <span className="font-mono">.m3u</span> na telefon/komputer i wgraj go przyciskiem powyżej. Możesz też wkleić pojedynczy link <span className="font-mono">http://</span> lub <span className="font-mono">https://</span>.
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-[11px] text-slate-500">
              {sourceMode === 'manual'
                ? 'Utworzy pustą playlistę, do której ręcznie dodasz pojedyncze strumienie.'
                : 'Limit: do 5 000 kanałów na jedną playlistę. Prywatne i lokalne adresy są automatycznie blokowane.'}
            </span>
            <button
              type="submit"
              disabled={creatingPlaylist}
              className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              {creatingPlaylist
                ? 'Zapisywanie...'
                : sourceMode === 'manual'
                  ? 'Utwórz playlistę'
                  : 'Importuj playlistę'}
            </button>
          </div>
        </form>
      </section>

      {/* Playlists List */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E]">
          <h2 className="text-sm font-semibold text-[#E6ECF5]">
            Twoje playlisty ({playlists.length})
          </h2>
        </div>

        {loading ? (
          <div className="p-5 space-y-3">
            {[1, 2].map((i) => (
              <div key={i} className="h-14 rounded-lg bg-[#101A2E] animate-pulse" />
            ))}
          </div>
        ) : playlists.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-2">
            <div className="w-10 h-10 rounded-lg bg-[#101A2E] border border-[#1D2E4E] flex items-center justify-center mx-auto text-[#60A5FA]">
              <Tv className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-semibold text-[#E6ECF5]">Brak playlist IPTV</h3>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Dodaj swoją pierwszą playlistę M3U powyżej lub utwórz ręczną listę kanałów, aby udostępnić telewizję w Nuvio TV.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {playlists.map((pl) => {
              const selected = pl.id === selectedPlaylistId;
              const sourceLabel =
                pl.sourceType === 'xtream'
                  ? `Xtream • ${pl.sourceHost || 'Codes'}`
                  : pl.sourceType === 'm3u_url'
                    ? pl.sourceHost || 'Link M3U'
                    : pl.sourceType === 'm3u_text'
                      ? 'Wklejony M3U'
                      : 'Ręczna lista';
              return (
                <div
                  key={pl.id}
                  className={`p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition-colors ${
                    selected ? 'bg-[#101C33]/70' : 'hover:bg-[#0D172B]/50'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-sm">
                      <span className="font-semibold text-[#E6ECF5]">{pl.name}</span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className={`text-xs font-medium ${pl.isEnabled ? 'text-emerald-400' : 'text-slate-500'}`}>
                        {pl.isEnabled ? 'Aktywna' : 'Wyłączona'}
                      </span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="font-mono text-xs text-[#60A5FA] tabular-nums">
                        {pl.channelCount} kanałów
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-400 font-mono">
                      <span>{sourceLabel}</span>
                      {pl.lastSyncedAt && (
                        <span className="text-slate-500 font-sans">
                          Aktualizacja: {formatDateTimePl(pl.lastSyncedAt)}
                        </span>
                      )}
                    </div>
                    {pl.lastSyncError && (
                      <div className="text-xs text-red-400 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>{pl.lastSyncError}</span>
                      </div>
                    )}
                    {(() => {
                      const epgSt = epgStatuses.find((s) => s.playlistId === pl.id);
                      if (!pl.epgUrl) return null;
                      return (
                        <div className="text-[11px] flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-400">
                          <span className={epgSt?.loaded ? 'text-emerald-400 font-medium' : epgSt?.lastError ? 'text-red-400' : 'text-amber-300'}>
                            {epgSt?.loaded
                              ? `EPG aktywne (${epgSt.programmeCount} programów)`
                              : epgSt?.lastError
                                ? `EPG błąd: ${epgSt.lastError}`
                                : 'EPG ustawione — kliknij „Odśwież EPG”'}
                          </span>
                        </div>
                      );
                    })()}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPlaylistId(pl.id);
                        setChannelOffset(0);
                        setChannelGroup('all');
                        setChannelSearch('');
                      }}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 whitespace-nowrap ${
                        selected
                          ? 'bg-[#2563EB] text-white'
                          : 'border border-[#1D2E4E] hover:bg-[#101A2E] text-slate-200'
                      }`}
                    >
                      <Tv className="w-3.5 h-3.5" />
                      Kanały
                    </button>

                    {pl.epgUrl && (
                      <button
                        type="button"
                        disabled={syncingEpgId === pl.id}
                        onClick={() => void handleSyncEpg(pl)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-emerald-300 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${syncingEpgId === pl.id ? 'animate-spin' : ''}`} />
                        Odśwież EPG
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setEpgModalPlaylist(pl);
                        setEpgInputUrl(pl.epgUrl || '');
                      }}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-[#93C5FD] flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      {pl.epgUrl ? 'EPG' : 'Dodaj EPG'}
                    </button>

                    {pl.sourceUrl && (
                      <button
                        type="button"
                        disabled={busyPlaylistId === pl.id}
                        onClick={() => void handleSyncPlaylist(pl)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${busyPlaylistId === pl.id ? 'animate-spin' : ''}`} />
                        Odśwież
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={busyPlaylistId === pl.id}
                      onClick={() => void handleTogglePlaylist(pl)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                    >
                      <Power className="w-3.5 h-3.5" />
                      {pl.isEnabled ? 'Wyłącz' : 'Włącz'}
                    </button>

                    <button
                      type="button"
                      disabled={busyPlaylistId === pl.id}
                      onClick={() => setDeletePlaylistTarget(pl)}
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

      {/* Channel Management Panel */}
      {selectedPlaylist && (
        <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#1D2E4E] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#E6ECF5]">
                Kanały: {selectedPlaylist.name}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                {channelsTotal === 0
                  ? 'Brak dopasowanych kanałów'
                  : `Wyświetlanie ${pageStart}–${pageEnd} z ${channelsTotal}`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAddChannel((prev) => !prev)}
              className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {showAddChannel ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              {showAddChannel ? 'Anuluj' : 'Dodaj kanał'}
            </button>
          </div>

          {showAddChannel && (
            <form
              onSubmit={handleAddChannel}
              className="p-5 border-b border-[#1D2E4E] bg-[#080F1D] grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
            >
              <div className="md:col-span-3">
                <label htmlFor="new-ch-name" className="block text-xs font-medium text-slate-300 mb-1">
                  Nazwa kanału
                </label>
                <input
                  id="new-ch-name"
                  type="text"
                  required
                  value={newChName}
                  onChange={(e) => setNewChName(e.target.value)}
                  placeholder="np. TVP 1 HD"
                  className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div className="md:col-span-2">
                <label htmlFor="new-ch-group" className="block text-xs font-medium text-slate-300 mb-1">
                  Kategoria
                </label>
                <input
                  id="new-ch-group"
                  type="text"
                  value={newChGroup}
                  onChange={(e) => setNewChGroup(e.target.value)}
                  placeholder="Ogólne"
                  className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div className="md:col-span-3">
                <label htmlFor="new-ch-stream" className="block text-xs font-medium text-slate-300 mb-1">
                  Adres strumienia (URL)
                </label>
                <input
                  id="new-ch-stream"
                  type="url"
                  required
                  value={newChStreamUrl}
                  onChange={(e) => setNewChStreamUrl(e.target.value)}
                  placeholder="https://.../stream.m3u8"
                  className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div className="md:col-span-2">
                <label htmlFor="new-ch-logo" className="block text-xs font-medium text-slate-300 mb-1">
                  Logo URL (opc.)
                </label>
                <input
                  id="new-ch-logo"
                  type="url"
                  value={newChLogo}
                  onChange={(e) => setNewChLogo(e.target.value)}
                  placeholder="https://.../logo.png"
                  className="w-full min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div className="md:col-span-2">
                <button
                  type="submit"
                  disabled={addingChannel}
                  className="w-full min-h-[36px] px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {addingChannel ? 'Dodawanie...' : 'Zapisz kanał'}
                </button>
              </div>
              <div className="md:col-span-4">
                <label htmlFor="new-ch-tvgid" className="block text-[11px] text-slate-400 mb-1">
                  Identyfikator EPG / tvg-id (opcjonalnie)
                </label>
                <input
                  id="new-ch-tvgid"
                  type="text"
                  value={newChTvgId}
                  onChange={(e) => setNewChTvgId(e.target.value)}
                  placeholder="np. TVP1.pl"
                  className="w-full min-h-[34px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
                />
              </div>
            </form>
          )}

          {/* Filter bar */}
          <div className="px-5 py-3 border-b border-[#1D2E4E] flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={channelSearch}
                onChange={(e) => {
                  setChannelSearch(e.target.value);
                  setChannelOffset(0);
                }}
                placeholder="Szukaj kanału..."
                className="w-full min-h-[36px] pl-9 pr-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            <select
              value={channelGroup}
              onChange={(e) => {
                setChannelGroup(e.target.value);
                setChannelOffset(0);
              }}
              aria-label="Filtruj po kategorii"
              className="min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB] sm:w-56"
            >
              <option value="all">Wszystkie kategorie</option>
              {channelGroups.map((g) => (
                <option key={g.name} value={g.name}>
                  {g.name} ({g.count})
                </option>
              ))}
            </select>
          </div>

          {channelsLoading ? (
            <div className="p-5 space-y-2.5">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-12 rounded-lg bg-[#101A2E] animate-pulse" />
              ))}
            </div>
          ) : channels.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-slate-500">
              Brak kanałów spełniających kryteria. Dodaj kanał przyciskiem „Dodaj kanał” powyżej.
            </div>
          ) : (
            <div className="divide-y divide-[#1D2E4E]">
              {channels.map((ch) => (
                <div
                  key={ch.id}
                  className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <ChannelLogo logoUrl={ch.logoUrl} name={ch.name} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span className={`font-semibold ${ch.isEnabled ? 'text-[#E6ECF5]' : 'text-slate-500 line-through'}`}>
                          {ch.name}
                        </span>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="text-slate-400">{ch.groupTitle}</span>
                        {!ch.isEnabled && (
                          <span className="text-slate-500">(Ukryty)</span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 truncate max-w-md mt-0.5">
                        {ch.streamUrl}
                      </div>
                      {ch.epgNow && (
                        <div className="text-[11px] text-emerald-300/90 mt-0.5 truncate max-w-lg">
                          <span className="font-mono text-emerald-400">{ch.epgNow.start}–{ch.epgNow.stop}</span>{' '}
                          <span className="font-medium">{ch.epgNow.title}</span>
                          {ch.epgNext && (
                            <span className="text-slate-400">
                              {' '}· Za chwilę ({ch.epgNext.start}): {ch.epgNext.title}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={busyChannelId === ch.id}
                      onClick={() => void handleToggleFavorite(ch)}
                      aria-label={
                        favoriteIds.has(ch.id)
                          ? `Usuń kanał ${ch.name} z ulubionych`
                          : `Dodaj kanał ${ch.name} do ulubionych`
                      }
                      title={favoriteIds.has(ch.id) ? 'Usuń z ulubionych' : 'Dodaj do ulubionych'}
                      className={`min-h-[34px] w-[34px] rounded-lg border inline-flex items-center justify-center disabled:opacity-60 transition-colors ${
                        favoriteIds.has(ch.id)
                          ? 'border-amber-500/60 bg-amber-500/15 text-amber-400 hover:bg-amber-500/25'
                          : 'border-[#1D2E4E] hover:bg-[#101A2E] text-slate-400 hover:text-amber-300'
                      }`}
                    >
                      <Star className={`w-3.5 h-3.5 ${favoriteIds.has(ch.id) ? 'fill-amber-400' : ''}`} />
                    </button>
                    <button
                      type="button"
                      disabled={busyChannelId === ch.id}
                      onClick={() => openEditChannel(ch)}
                      className="min-h-[34px] px-2.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs text-slate-300 inline-flex items-center gap-1 disabled:opacity-60"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      Edytuj
                    </button>
                    <button
                      type="button"
                      disabled={busyChannelId === ch.id}
                      onClick={() => void handleToggleChannel(ch)}
                      className="min-h-[34px] px-2.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs text-slate-300 inline-flex items-center gap-1 disabled:opacity-60"
                    >
                      <Power className="w-3.5 h-3.5" />
                      {ch.isEnabled ? 'Ukryj' : 'Pokaż'}
                    </button>
                    <button
                      type="button"
                      disabled={busyChannelId === ch.id}
                      onClick={() => setDeleteChannelTarget(ch)}
                      aria-label={`Usuń kanał ${ch.name}`}
                      className="min-h-[34px] w-[34px] rounded-lg border border-red-900/60 hover:bg-red-950/40 text-red-400 inline-flex items-center justify-center disabled:opacity-60"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {channelsTotal > CHANNEL_PAGE_SIZE && (
            <div className="px-5 py-3 border-t border-[#1D2E4E] flex items-center justify-between text-xs text-slate-400">
              <span className="font-mono tabular-nums">
                {pageStart}–{pageEnd} / {channelsTotal}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={channelOffset === 0 || channelsLoading}
                  onClick={() => setChannelOffset((prev) => Math.max(0, prev - CHANNEL_PAGE_SIZE))}
                  className="min-h-[34px] px-3 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-slate-200 inline-flex items-center gap-1 disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Poprzednia
                </button>
                <button
                  type="button"
                  disabled={channelOffset + CHANNEL_PAGE_SIZE >= channelsTotal || channelsLoading}
                  onClick={() => setChannelOffset((prev) => prev + CHANNEL_PAGE_SIZE)}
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

      {/* Nuvio TV Installation Section */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] space-y-1">
          <h2 className="text-sm font-semibold text-[#E6ECF5]">
            Instalacja w Nuvio TV ({links.length})
          </h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            Każde konto otrzymuje osobisty link IPTV (<span className="font-mono text-slate-300">/iptv/manifest.json</span> do Nuvio TV oraz <span className="font-mono text-slate-300">/iptv/playlist.m3u</span> do VLC / TiviMate). Po wygaśnięciu lub zablokowaniu abonamentu strumienie są natychmiast odcinane.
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
              Obecny adres ({effectiveBaseUrl || 'podgląd lokalny'}) nie jest publiczny. Ustaw publiczny adres HTTPS w zakładce <strong className="text-amber-200">Dodatek Nuvio</strong>, aby telewizor mógł pobrać kanały.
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
            <p className="text-xs text-slate-400">
              Brak kont w systemie. Dodaj pierwsze konto, aby wygenerować link IPTV.
            </p>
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
                  onClick={() => void handleGenerateIptvLink(item)}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busyAccountId === item.accountRefId ? 'animate-spin' : ''}`} />
                  {item.hasToken ? 'Nowy link IPTV' : 'Generuj link IPTV'}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Edit Channel Modal */}
      {editChannel && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-channel-title"
        >
          <form
            onSubmit={handleSaveChannel}
            className="w-full max-w-lg bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 id="edit-channel-title" className="text-base font-semibold text-[#E6ECF5]">
                Edytuj kanał IPTV
              </h3>
              <button
                type="button"
                onClick={() => setEditChannel(null)}
                aria-label="Zamknij"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="edit-ch-name" className="block text-xs font-medium text-slate-300 mb-1">
                  Nazwa kanału
                </label>
                <input
                  id="edit-ch-name"
                  type="text"
                  required
                  value={editChName}
                  onChange={(e) => setEditChName(e.target.value)}
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label htmlFor="edit-ch-group" className="block text-xs font-medium text-slate-300 mb-1">
                  Kategoria
                </label>
                <input
                  id="edit-ch-group"
                  type="text"
                  value={editChGroup}
                  onChange={(e) => setEditChGroup(e.target.value)}
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
                />
              </div>
            </div>

            <div>
              <label htmlFor="edit-ch-stream" className="block text-xs font-medium text-slate-300 mb-1">
                Adres strumienia (URL)
              </label>
              <input
                id="edit-ch-stream"
                type="url"
                required
                value={editChStreamUrl}
                onChange={(e) => setEditChStreamUrl(e.target.value)}
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="edit-ch-logo" className="block text-xs font-medium text-slate-300 mb-1">
                  Logo URL
                </label>
                <input
                  id="edit-ch-logo"
                  type="url"
                  value={editChLogo}
                  onChange={(e) => setEditChLogo(e.target.value)}
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label htmlFor="edit-ch-tvgid" className="block text-xs font-medium text-slate-300 mb-1">
                  tvg-id (EPG)
                </label>
                <input
                  id="edit-ch-tvgid"
                  type="text"
                  value={editChTvgId}
                  onChange={(e) => setEditChTvgId(e.target.value)}
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#1D2E4E]">
              <button
                type="button"
                onClick={() => setEditChannel(null)}
                className="min-h-[38px] px-4 rounded-lg border border-[#1D2E4E] text-xs font-medium text-slate-200 hover:bg-[#101A2E]"
              >
                Anuluj
              </button>
              <button
                type="submit"
                disabled={savingChannel}
                className="min-h-[38px] px-4 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white"
              >
                {savingChannel ? 'Zapisywanie...' : 'Zapisz zmiany'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Generated IPTV Link Modal */}
      {generatedModal && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="iptv-generated-title"
        >
          <div className="w-full max-w-xl bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 id="iptv-generated-title" className="text-base font-semibold text-[#E6ECF5]">
                Linki IPTV gotowe: {generatedModal.login}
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
              Skopiuj adresy teraz — ze względów bezpieczeństwa pełny token nie będzie ponownie wyświetlany. W Nuvio TV otwórz <span className="font-semibold">Ustawienia → Dodatki</span> i wklej link <span className="font-mono">manifest.json</span>.
            </p>

            {publicUrlCheck && publicUrlCheck.configured && !publicUrlCheck.isCurrentVersion && (
              <div className="rounded-lg bg-red-950/45 border border-red-800/70 p-3 text-xs text-red-200 leading-relaxed">
                {publicUrlCheck.message}
              </div>
            )}

            {generatedModal.isPrivatePreviewHost && (
              <div className="rounded-lg bg-amber-950/40 border border-amber-700/60 p-3 text-xs text-amber-200 leading-relaxed">
                Ten adres wskazuje na prywatny podgląd lokalny. Nuvio TV nie pobierze z niego kanałów — zapisz publiczny adres HTTPS w zakładce „Dodatek Nuvio” i wygeneruj link ponownie.
              </div>
            )}

            <div className="space-y-3">
              <div>
                <div className="text-[11px] font-medium text-slate-300 mb-1.5">
                  Dodatek IPTV dla Nuvio TV (Stremio v3)
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                  <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                    {generatedModal.iptvManifestUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl(generatedModal.iptvManifestUrl, 'link IPTV (manifest.json)')}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center justify-center gap-1.5 shrink-0"
                  >
                    {copiedUrl === generatedModal.iptvManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedUrl === generatedModal.iptvManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                  </button>
                </div>
              </div>

              <div>
                <div className="text-[11px] font-medium text-slate-300 mb-1.5">
                  Playlista M3U dla VLC / TiviMate / IPTV Smarters
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                  <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                    {generatedModal.iptvM3uUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl(generatedModal.iptvM3uUrl, 'link playlisty M3U')}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                  >
                    {copiedUrl === generatedModal.iptvM3uUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedUrl === generatedModal.iptvM3uUrl ? 'Skopiowano' : 'Kopiuj'}
                  </button>
                </div>
              </div>

              <div className="pt-2 border-t border-[#1D2E4E] space-y-2.5">
                <div>
                  <div className="text-[11px] font-medium text-slate-300 mb-1.5">
                    Program TV — EPG (XMLTV dla TiviMate / IPTV Smarters)
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                    <code className="flex-1 min-w-0 font-mono text-[11px] text-[#93C5FD] break-all select-all">
                      {generatedModal.iptvEpgUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl(generatedModal.iptvEpgUrl, 'link EPG (XMLTV)')}
                      className="min-h-[34px] px-3 py-1 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                    >
                      {copiedUrl === generatedModal.iptvEpgUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedUrl === generatedModal.iptvEpgUrl ? 'Skopiowano' : 'Kopiuj'}
                    </button>
                  </div>
                </div>

                {generatedModal.xtream && (
                  <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3 space-y-2">
                    <div className="text-[11px] font-semibold text-[#E6ECF5]">
                      Dane logowania Xtream Codes (TiviMate / IPTV Smarters / XCIPTV)
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 text-[11px]">
                      {[
                        { label: 'Serwer', val: generatedModal.xtream.serverUrl },
                        { label: 'Login', val: generatedModal.xtream.username },
                        { label: 'Hasło', val: generatedModal.xtream.password },
                      ].map((row) => (
                        <div key={row.label} className="flex items-center gap-2">
                          <span className="text-slate-400 w-14 shrink-0">{row.label}:</span>
                          <code className="flex-1 min-w-0 font-mono text-[#93C5FD] truncate select-all">
                            {row.val}
                          </code>
                          <button
                            type="button"
                            onClick={() => void handleCopyUrl(row.val, `${row.label} Xtream Codes`)}
                            className="px-2 py-0.5 rounded border border-[#1D2E4E] hover:bg-[#101A2E] text-[10px] font-medium text-slate-200 shrink-0"
                          >
                            {copiedUrl === row.val ? 'OK' : 'Kopiuj'}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <div className="text-[11px] font-medium text-slate-300 mb-1.5">
                    Dodatek VOD — Filmy i Seriale (ten sam token)
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                    <code className="flex-1 min-w-0 font-mono text-[11px] text-[#93C5FD] break-all select-all">
                      {generatedModal.vodManifestUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl(generatedModal.vodManifestUrl, 'link VOD (manifest.json)')}
                      className="min-h-[34px] px-3 py-1 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                    >
                      {copiedUrl === generatedModal.vodManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedUrl === generatedModal.vodManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                    </button>
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-400 mb-1">
                    Dodatek statusu abonamentu (ten sam token)
                  </div>
                  <code className="block font-mono text-[11px] text-slate-400 break-all select-all">
                    {generatedModal.statusManifestUrl}
                  </code>
                </div>
              </div>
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
          aria-labelledby="iptv-preview-title"
        >
          <div className="w-full max-w-2xl bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4 max-h-[88vh] flex flex-col">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 id="iptv-preview-title" className="text-base font-semibold text-[#E6ECF5]">
                  Podgląd dodatku IPTV w Nuvio TV
                </h3>
                <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                  {previewModal.totalChannels} aktywnych kanałów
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
                onClick={() => setPreviewModal({ ...previewModal, tab: 'tv' })}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                  previewModal.tab === 'tv'
                    ? 'bg-[#2563EB] text-white'
                    : 'border border-[#1D2E4E] text-slate-300 hover:bg-[#101A2E]'
                }`}
              >
                <Tv className="w-3.5 h-3.5" />
                Kanały w katalogu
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
              <div className="flex-1 overflow-auto space-y-3">
                {previewModal.sampleChannels.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">
                    Brak aktywnych kanałów IPTV do wyświetlenia. Dodaj playlistę lub kanał powyżej.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {previewModal.sampleChannels.map((ch) => (
                      <div
                        key={ch.id}
                        className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3 flex items-center gap-3"
                      >
                        <ChannelLogo logoUrl={ch.logoUrl} name={ch.name} />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#E6ECF5] truncate">
                            {ch.name}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">
                            {ch.groupTitle}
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

      {epgModalPlaylist && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="iptv-epg-title"
        >
          <form
            onSubmit={(e) => void handleSaveEpg(e)}
            className="w-full max-w-lg bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 id="iptv-epg-title" className="text-base font-semibold text-[#E6ECF5]">
                Program TV (EPG): {epgModalPlaylist.name}
              </h3>
              <button
                type="button"
                onClick={() => setEpgModalPlaylist(null)}
                aria-label="Zamknij"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2">
              <label htmlFor="modal-epg-url" className="block text-xs font-medium text-slate-300">
                Adres XMLTV EPG (obsługuje <span className="font-mono">.xml</span> oraz <span className="font-mono">.xml.gz</span>)
              </label>
              <input
                id="modal-epg-url"
                type="url"
                value={epgInputUrl}
                onChange={(e) => setEpgInputUrl(e.target.value)}
                placeholder="https://example.com/epg.xml.gz"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
              />
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Kanały są dopasowywane automatycznie po <span className="font-mono">tvg-id</span> (np. <span className="font-mono">TVP1.pl</span>) oraz po nazwie. Po zapisaniu program TV pojawi się w opisach kanałów w Nuvio TV, w pliku <span className="font-mono">epg.xml</span> i w API Xtream Codes. Zostaw puste pole, aby usunąć EPG.
              </p>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#1D2E4E]">
              <button
                type="button"
                onClick={() => setEpgModalPlaylist(null)}
                className="min-h-[38px] px-4 rounded-lg border border-[#1D2E4E] text-xs font-medium text-slate-200 hover:bg-[#101A2E]"
              >
                Anuluj
              </button>
              <button
                type="submit"
                disabled={savingEpg}
                className="min-h-[38px] px-4 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white"
              >
                {savingEpg ? 'Zapisywanie...' : 'Zapisz i pobierz EPG'}
              </button>
            </div>
          </form>
        </div>
      )}

      {deletePlaylistTarget && (
        <ConfirmDialog
          title={`Usunąć playlistę „${deletePlaylistTarget.name}”?`}
          description={`Wszystkie kanały należące do tej playlisty (${deletePlaylistTarget.channelCount}) zostaną trwale usunięte.`}
          confirmLabel="Usuń playlistę"
          destructive
          busy={busyPlaylistId === deletePlaylistTarget.id}
          onCancel={() => setDeletePlaylistTarget(null)}
          onConfirm={() => void handleConfirmDeletePlaylist()}
        />
      )}

      {deleteChannelTarget && (
        <ConfirmDialog
          title={`Usunąć kanał „${deleteChannelTarget.name}”?`}
          description="Kanał zniknie natychmiast z katalogu Nuvio TV i eksportowanej playlisty M3U."
          confirmLabel="Usuń kanał"
          destructive
          busy={busyChannelId === deleteChannelTarget.id}
          onCancel={() => setDeleteChannelTarget(null)}
          onConfirm={() => void handleConfirmDeleteChannel()}
        />
      )}
    </div>
  );
}
