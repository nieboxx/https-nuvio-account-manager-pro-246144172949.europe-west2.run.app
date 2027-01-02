import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Film,
  Link2,
  Plus,
  Power,
  RefreshCw,
  Server,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import type { AddonLinkInfo, JellyfinMediaEntry, JellyfinServer } from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl } from '../../lib/format';
import { ConfirmDialog } from '../ConfirmDialog';
import { StatusText } from '../StatusText';

interface JellyfinViewProps {
  onCreateAccount: () => void;
  onToast: (message: string, tone?: 'info' | 'error') => void;
}

type M3uScope = 'all' | 'live' | 'movies' | 'series';

export function JellyfinView({ onCreateAccount, onToast }: JellyfinViewProps) {
  const [servers, setServers] = useState<JellyfinServer[]>([]);
  const [links, setLinks] = useState<AddonLinkInfo[]>([]);
  const [savedPublicUrl, setSavedPublicUrl] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<JellyfinServer | null>(null);

  // Add server form
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [authMode, setAuthMode] = useState<'credentials' | 'token'>('credentials');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [userId, setUserId] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [includeLiveTv, setIncludeLiveTv] = useState(true);
  const [includeMovies, setIncludeMovies] = useState(true);
  const [includeSeries, setIncludeSeries] = useState(true);
  const [creating, setCreating] = useState(false);

  // Edit credentials inline modal
  const [editTarget, setEditTarget] = useState<JellyfinServer | null>(null);
  const [editUsername, setEditUsername] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editToken, setEditToken] = useState('');
  const [editUserId, setEditUserId] = useState('');
  const [editIncludeLiveTv, setEditIncludeLiveTv] = useState(true);
  const [editIncludeMovies, setEditIncludeMovies] = useState(true);
  const [editIncludeSeries, setEditIncludeSeries] = useState(true);
  const [editSaving, setEditSaving] = useState(false);

  // Preview items
  const [previewServer, setPreviewServer] = useState<JellyfinServer | null>(null);
  const [previewEntries, setPreviewEntries] = useState<JellyfinMediaEntry[]>([]);
  const [previewCounts, setPreviewCounts] = useState<{
    live: number;
    movie: number;
    series: number;
    total: number;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewFilter, setPreviewFilter] = useState<'all' | 'live' | 'movie' | 'series'>('all');
  const [previewDiagnostics, setPreviewDiagnostics] = useState<{
    discoveredSeriesCount: number;
    episodeLookupAttempts: number;
    episodeLookupErrors: number;
    viewsSummary: string[];
    note: string | null;
  } | null>(null);

  // M3U link generator
  const [m3uScope, setM3uScope] = useState<M3uScope>('all');
  const [selectedServerFilter, setSelectedServerFilter] = useState<string>('all');
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  const [generatedModal, setGeneratedModal] = useState<{
    login: string;
    m3uUrl: string;
    xtream?: { serverUrl: string; username: string; password: string };
  } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [srvRes, linksRes] = await Promise.all([
        api.getJellyfinServers(),
        api.getAddonLinks().catch(() => ({ links: [], publicBaseUrl: '' } as { links: AddonLinkInfo[]; publicBaseUrl?: string })),
      ]);
      setServers(srvRes.servers);
      setLinks(linksRes.links || []);
      setSavedPublicUrl((linksRes as { publicBaseUrl?: string }).publicBaseUrl || '');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać listy serwerów Jellyfin.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleAddServer(event: FormEvent) {
    event.preventDefault();
    setCreating(true);
    try {
      const res = await api.createJellyfinServer({
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        username: authMode === 'credentials' ? username.trim() : '',
        password: authMode === 'credentials' ? password : '',
        accessToken: authMode === 'token' ? accessToken.trim() : '',
        userId: authMode === 'token' ? userId.trim() : '',
        includeLiveTv,
        includeMovies,
        includeSeries,
        isEnabled: true,
      });
      setName('');
      setBaseUrl('');
      setUsername('');
      setPassword('');
      setAccessToken('');
      setUserId('');
      if (res.authWarning) {
        onToast(res.authWarning, 'info');
      } else if (res.counts) {
        onToast(
          `Dodano serwer „${res.server.name}” (TV: ${res.counts.live}, Filmy: ${res.counts.movie}, Seriale: ${res.counts.series}).`,
          'info',
        );
      } else {
        onToast(`Dodano serwer „${res.server.name}”.`, 'info');
      }
      await loadAll();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się dodać serwera Jellyfin.', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function handleTestServer(srv: JellyfinServer) {
    setBusyId(srv.id);
    try {
      const res = await api.testJellyfinServer(srv.id);
      if (!res.authenticated) {
        onToast(res.message || 'Serwer działa — uzupełnij dane logowania.', 'info');
      } else {
        onToast(
          `Połączenie OK (${res.latencyMs ?? 0} ms) — TV: ${res.counts.live}, Filmy: ${res.counts.movie}, Seriale: ${res.counts.series}.`,
          'info',
        );
      }
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Test połączenia nie powiódł się.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleEnabled(srv: JellyfinServer) {
    setBusyId(srv.id);
    try {
      const res = await api.updateJellyfinServer(srv.id, { isEnabled: !srv.isEnabled });
      setServers((prev) => prev.map((item) => (item.id === srv.id ? res.server : item)));
      onToast(res.server.isEnabled ? 'Serwer włączony.' : 'Serwer wyłączony.', 'info');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zmienić statusu serwera.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleOpenPreview(srv: JellyfinServer, refresh = false) {
    setPreviewServer(srv);
    setPreviewLoading(true);
    try {
      const res = await api.getJellyfinServerItems(srv.id, refresh);
      setPreviewEntries(res.entries);
      setPreviewCounts(res.counts);
      setPreviewDiagnostics(res.diagnostics || null);
    } catch (err) {
      setPreviewEntries([]);
      setPreviewCounts(null);
      setPreviewDiagnostics(null);
      onToast(err instanceof ApiError ? err.message : 'Nie udało się pobrać zawartości serwera.', 'error');
    } finally {
      setPreviewLoading(false);
    }
  }

  function openEditModal(srv: JellyfinServer) {
    setEditTarget(srv);
    setEditUsername(srv.username || '');
    setEditPassword('');
    setEditToken('');
    setEditUserId(srv.userId || '');
    setEditIncludeLiveTv(srv.includeLiveTv);
    setEditIncludeMovies(srv.includeMovies);
    setEditIncludeSeries(srv.includeSeries);
  }

  async function handleSaveEdit(event: FormEvent) {
    event.preventDefault();
    if (!editTarget) return;
    setEditSaving(true);
    try {
      const res = await api.updateJellyfinServer(editTarget.id, {
        username: editUsername.trim(),
        ...(editPassword ? { password: editPassword } : {}),
        ...(editToken.trim() ? { accessToken: editToken.trim() } : {}),
        userId: editUserId.trim(),
        includeLiveTv: editIncludeLiveTv,
        includeMovies: editIncludeMovies,
        includeSeries: editIncludeSeries,
      });
      setServers((prev) => prev.map((item) => (item.id === editTarget.id ? res.server : item)));
      setEditTarget(null);
      onToast(`Zaktualizowano ustawienia dla „${res.server.name}”.`, 'info');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zapisać zmian.', 'error');
    } finally {
      setEditSaving(false);
    }
  }

  async function handleDeleteConfirm() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setBusyId(target.id);
    try {
      await api.deleteJellyfinServer(target.id);
      setServers((prev) => prev.filter((item) => item.id !== target.id));
      if (previewServer?.id === target.id) {
        setPreviewServer(null);
        setPreviewEntries([]);
      }
      onToast(`Usunięto serwer „${target.name}”.`, 'info');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się usunąć serwera.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleGenerateM3u(item: AddonLinkInfo) {
    setBusyAccountId(item.accountRefId);
    try {
      const res = await api.generateAddonLink(item.accountRefId, savedPublicUrl || undefined);
      const baseM3u =
        res.jellyfinM3uUrl ||
        res.manifestUrl.replace(/\/manifest\.json$/, '/jellyfin/playlist.m3u');
      const params = new URLSearchParams();
      if (m3uScope !== 'all') params.set('scope', m3uScope);
      if (selectedServerFilter !== 'all') params.set('serverId', selectedServerFilter);
      const qs = params.toString();
      setGeneratedModal({
        login: res.accountLogin,
        m3uUrl: qs ? `${baseM3u}?${qs}` : baseM3u,
        xtream: res.xtream
          ? {
              serverUrl: res.xtream.serverUrl,
              username: res.xtream.username,
              password: res.xtream.password,
            }
          : undefined,
      });
      setCopiedUrl(null);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się wygenerować linku M3U.', 'error');
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handleCopyUrl(url: string, label = 'link playlisty M3U') {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      onToast(`Skopiowano ${label}.`, 'info');
    } catch {
      onToast('Nie udało się skopiować — zaznacz tekst ręcznie.', 'error');
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[#E6ECF5] flex items-center gap-2">
            <Server className="w-5 h-5 text-[#60A5FA]" />
            Serwery Jellyfin / AIOStreams (lista IPTV)
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Podłącz serwer kompatybilny z Jellyfin API (np. AIOStreams <span className="font-mono text-slate-300">/jellyfin</span>), aby udostępniać kanały TV na żywo, filmy i seriale jako zwykłą listę M3U IPTV.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="min-h-[38px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 self-start sm:self-center"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Odśwież
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-900/60 bg-red-950/30 px-4 py-3 text-xs text-red-300">
          {error}
        </div>
      )}

      {/* Add server form */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#E6ECF5]">Dodaj serwer Jellyfin / AIOStreams</h2>
          <div className="inline-flex rounded-lg border border-[#1D2E4E] bg-[#060A12] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setAuthMode('credentials')}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                authMode === 'credentials' ? 'bg-[#2563EB] text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Login + hasło / PIN
            </button>
            <button
              type="button"
              onClick={() => setAuthMode('token')}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                authMode === 'token' ? 'bg-[#2563EB] text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Token / klucz API
            </button>
          </div>
        </div>

        <form onSubmit={handleAddServer} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-4 space-y-1">
              <label htmlFor="jf-name" className="block text-[11px] font-medium text-slate-300">
                Nazwa
              </label>
              <input
                id="jf-name"
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="np. AIOStreams Jellyfin"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <div className="md:col-span-8 space-y-1">
              <label htmlFor="jf-url" className="block text-[11px] font-medium text-slate-300">
                Adres serwera Jellyfin
              </label>
              <input
                id="jf-url"
                type="url"
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://aiostreams.fortheweak.cloud/jellyfin"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
          </div>

          {authMode === 'credentials' ? (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-5 space-y-1">
                <label htmlFor="jf-user" className="block text-[11px] font-medium text-slate-300">
                  Login / profil UUID <span className="text-slate-500">(opcjonalnie teraz)</span>
                </label>
                <input
                  id="jf-user"
                  type="text"
                  maxLength={160}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="UUID profilu lub nazwa użytkownika"
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div className="md:col-span-5 space-y-1">
                <label htmlFor="jf-pass" className="block text-[11px] font-medium text-slate-300">
                  Hasło / PIN <span className="text-slate-500">(szyfrowane w bazie)</span>
                </label>
                <div className="relative">
                  <input
                    id="jf-pass"
                    type={showSecret ? 'text' : 'password'}
                    maxLength={300}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Hasło lub PIN profilu"
                    className="w-full min-h-[38px] pl-3 pr-9 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((v) => !v)}
                    aria-label={showSecret ? 'Ukryj hasło' : 'Pokaż hasło'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                  >
                    {showSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
              <div className="md:col-span-2 flex items-end">
                <button
                  type="submit"
                  disabled={creating}
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {creating ? 'Sprawdzam...' : 'Dodaj'}
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-6 space-y-1">
                <label htmlFor="jf-token" className="block text-[11px] font-medium text-slate-300">
                  Token / klucz API Jellyfin
                </label>
                <div className="relative">
                  <input
                    id="jf-token"
                    type={showSecret ? 'text' : 'password'}
                    maxLength={400}
                    value={accessToken}
                    onChange={(e) => setAccessToken(e.target.value)}
                    placeholder="Wklej token dostępu Jellyfin"
                    className="w-full min-h-[38px] pl-3 pr-9 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((v) => !v)}
                    aria-label={showSecret ? 'Ukryj token' : 'Pokaż token'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                  >
                    {showSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
              <div className="md:col-span-4 space-y-1">
                <label htmlFor="jf-uid" className="block text-[11px] font-medium text-slate-300">
                  User ID <span className="text-slate-500">(opcjonalnie)</span>
                </label>
                <input
                  id="jf-uid"
                  type="text"
                  maxLength={120}
                  value={userId}
                  onChange={(e) => setUserId(e.target.value)}
                  placeholder="Wykrywane automatycznie"
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-500 focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div className="md:col-span-2 flex items-end">
                <button
                  type="submit"
                  disabled={creating}
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {creating ? 'Sprawdzam...' : 'Dodaj'}
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-slate-300">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeLiveTv}
                onChange={(e) => setIncludeLiveTv(e.target.checked)}
                className="rounded border-[#1D2E4E] bg-[#060A12] text-[#2563EB]"
              />
              Kanały TV na żywo
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeMovies}
                onChange={(e) => setIncludeMovies(e.target.checked)}
                className="rounded border-[#1D2E4E] bg-[#060A12] text-[#2563EB]"
              />
              Filmy z bibliotek
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeSeries}
                onChange={(e) => setIncludeSeries(e.target.checked)}
                className="rounded border-[#1D2E4E] bg-[#060A12] text-[#2563EB]"
              />
              Seriale (odcinki)
            </label>
          </div>
          <p className="text-[11px] text-slate-500">
            Hasła i tokeny są szyfrowane na serwerze (AES-256-GCM) i nigdy nie pojawiają się w linkach M3U dla odtwarzacza IPTV. W AIOStreams znajdziesz dane logowania w sekcji konfiguracji Jellyfin.
          </p>
        </form>
      </section>

      {/* Saved servers */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#E6ECF5]">
            Podłączone serwery ({servers.length})
          </h2>
        </div>

        {loading && servers.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-400">Ładowanie serwerów...</div>
        ) : servers.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-500">
            Brak zapisanych serwerów Jellyfin. Dodaj np.{' '}
            <span className="font-mono text-slate-300">https://aiostreams.fortheweak.cloud/jellyfin</span>{' '}
            powyżej.
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {servers.map((srv) => (
              <div
                key={srv.id}
                className="px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-[#E6ECF5]">{srv.name}</span>
                    <span
                      className={`text-[11px] font-semibold ${
                        srv.isEnabled ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {srv.isEnabled ? 'Aktywny' : 'Wyłączony'}
                    </span>
                    <span
                      className={`text-[11px] ${
                        srv.hasAuth ? 'text-sky-300' : 'text-amber-300'
                      }`}
                    >
                      {srv.hasAuth ? 'Zalogowano (dane zapisane)' : 'Brak danych logowania'}
                    </span>
                  </div>
                  <div className="text-xs font-mono text-slate-400 break-all">{srv.baseUrl}</div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
                    <span>
                      {srv.serverName || srv.productName}
                      {srv.serverVersion ? ` · v${srv.serverVersion}` : ''}
                    </span>
                    {srv.username && <span>Użytkownik: {srv.username}</span>}
                    <span>
                      Zakres:{' '}
                      {[
                        srv.includeLiveTv ? 'TV' : '',
                        srv.includeMovies ? 'Filmy' : '',
                        srv.includeSeries ? 'Seriale' : '',
                      ]
                        .filter(Boolean)
                        .join(', ') || 'brak'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={busyId === srv.id}
                    onClick={() => void handleTestServer(srv)}
                    className="min-h-[34px] px-3 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    Testuj
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditModal(srv)}
                    className="min-h-[34px] px-3 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200"
                  >
                    Dane logowania
                  </button>
                  <button
                    type="button"
                    disabled={!srv.hasAuth}
                    onClick={() => void handleOpenPreview(srv, false)}
                    className="min-h-[34px] px-3 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] disabled:opacity-40 text-xs font-medium text-[#93C5FD] inline-flex items-center gap-1.5"
                  >
                    <Tv className="w-3.5 h-3.5" />
                    Podgląd
                  </button>
                  <button
                    type="button"
                    disabled={busyId === srv.id}
                    onClick={() => void handleToggleEnabled(srv)}
                    title={srv.isEnabled ? 'Wyłącz serwer' : 'Włącz serwer'}
                    aria-label={srv.isEnabled ? 'Wyłącz serwer' : 'Włącz serwer'}
                    className="min-h-[34px] px-2.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-slate-300"
                  >
                    <Power className={`w-3.5 h-3.5 ${srv.isEnabled ? 'text-emerald-400' : 'text-slate-500'}`} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(srv)}
                    aria-label={`Usuń ${srv.name}`}
                    className="min-h-[34px] px-2.5 rounded-lg border border-red-900/60 hover:bg-red-950/50 text-red-300"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Preview list */}
      {previewServer && (
        <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#1D2E4E] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#E6ECF5]">
                Podgląd listy: {previewServer.name}
              </h2>
              {previewCounts && (
                <p className="text-[11px] text-slate-400 mt-0.5">
                  TV na żywo: {previewCounts.live} · Filmy: {previewCounts.movie} · Seriale: {previewCounts.series} · Łącznie: {previewCounts.total}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={previewLoading}
                onClick={() => void handleOpenPreview(previewServer, true)}
                className="min-h-[34px] px-3 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs text-slate-200 inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${previewLoading ? 'animate-spin' : ''}`} />
                Odśwież
              </button>
              <button
                type="button"
                onClick={() => setPreviewServer(null)}
                aria-label="Zamknij podgląd"
                className="min-h-[34px] px-2 rounded-lg text-slate-400 hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {previewCounts && !previewLoading && (
            <div className="px-5 py-2.5 border-b border-[#1D2E4E] flex flex-wrap gap-2 bg-[#060A12]/50">
              {[
                { id: 'all' as const, label: `Wszystkie (${previewCounts.total})` },
                { id: 'live' as const, label: `TV (${previewCounts.live})` },
                { id: 'movie' as const, label: `Filmy (${previewCounts.movie})` },
                { id: 'series' as const, label: `Seriale (${previewCounts.series})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setPreviewFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                    previewFilter === tab.id
                      ? 'bg-[#2563EB] border-[#2563EB] text-white'
                      : 'border-[#1D2E4E] text-slate-300 hover:bg-[#101A2E]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}

          {previewDiagnostics?.note && !previewLoading && (
            <div className="px-5 py-3 border-b border-[#1D2E4E] bg-amber-950/20 text-xs text-amber-200 space-y-1">
              <p>{previewDiagnostics.note}</p>
              {previewDiagnostics.viewsSummary.length > 0 && (
                <p className="text-[11px] text-slate-400">
                  Wykryte biblioteki: {previewDiagnostics.viewsSummary.join(', ')}
                </p>
              )}
            </div>
          )}

          {previewLoading ? (
            <div className="px-5 py-8 text-center text-xs text-slate-400">
              Pobieranie kanałów, filmów i odcinków seriali z serwera Jellyfin...
            </div>
          ) : previewEntries.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-slate-500">
              Serwer nie zwrócił jeszcze żadnych kanałów TV, filmów ani seriali dla tego profilu.
            </div>
          ) : (
            <div className="max-h-[400px] overflow-y-auto divide-y divide-[#1D2E4E]">
              {previewEntries
                .filter((e) => previewFilter === 'all' || e.kind === previewFilter)
                .slice(0, 300)
                .map((entry) => (
                  <div key={`${entry.serverId}-${entry.id}`} className="px-5 py-2.5 flex items-start justify-between gap-3 text-xs">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        {entry.kind === 'live' ? (
                          <Tv className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        ) : entry.kind === 'series' ? (
                          <Film className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                        ) : (
                          <Film className="w-3.5 h-3.5 text-[#60A5FA] shrink-0" />
                        )}
                        <span className="font-medium text-[#E6ECF5] truncate">
                          {entry.title}
                          {entry.year ? <span className="text-slate-500 font-normal"> ({entry.year})</span> : null}
                        </span>
                      </div>
                      {entry.overview && (
                        <p className="text-[11px] text-slate-400 line-clamp-2 pl-5">
                          {entry.overview}
                        </p>
                      )}
                    </div>
                    <span className="text-[11px] text-slate-400 shrink-0">{entry.groupTitle}</span>
                  </div>
                ))}
            </div>
          )}
        </section>
      )}

      {/* M3U link generator per account */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#E6ECF5] flex items-center gap-2">
                <Link2 className="w-4 h-4 text-[#60A5FA]" />
                Wygeneruj dane dla TiviMate (Xtream Codes i M3U)
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Dla opisów filmów i sezonów seriali w TiviMate użyj danych <span className="text-slate-200 font-medium">Xtream Codes</span>. Zwykły link M3U działa również w VLC, OTT Navigator i Nuvio TV.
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

          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="Zakres listy M3U"
              value={m3uScope}
              onChange={(e) => setM3uScope(e.target.value as M3uScope)}
              className="min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5]"
            >
              <option value="all">Wszystkie (TV + Filmy + Seriale)</option>
              <option value="live">Tylko kanały TV na żywo</option>
              <option value="movies">Tylko filmy</option>
              <option value="series">Tylko seriale</option>
            </select>
            {servers.length > 1 && (
              <select
                aria-label="Wybierz serwer Jellyfin"
                value={selectedServerFilter}
                onChange={(e) => setSelectedServerFilter(e.target.value)}
                className="min-h-[36px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5]"
              >
                <option value="all">Wszystkie aktywne serwery</option>
                {servers.map((srv) => (
                  <option key={srv.id} value={srv.id}>
                    {srv.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {links.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-500">
            Brak kont subskrypcyjnych. Dodaj konto, aby wygenerować link listy M3U.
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
                  disabled={busyAccountId === item.accountRefId || servers.length === 0}
                  onClick={() => void handleGenerateM3u(item)}
                  className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-xs font-semibold text-white shrink-0 self-start sm:self-center"
                >
                  {busyAccountId === item.accountRefId ? 'Generuję...' : 'Generuj link M3U'}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Edit credentials modal */}
      {editTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-md rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#E6ECF5]">
                Dane logowania — {editTarget.name}
              </h3>
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="text-slate-400 hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-300">Login / profil UUID</label>
                <input
                  type="text"
                  value={editUsername}
                  onChange={(e) => setEditUsername(e.target.value)}
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5]"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-300">
                  Nowe hasło / PIN <span className="text-slate-500">(zostaw puste, aby nie zmieniać)</span>
                </label>
                <input
                  type="password"
                  value={editPassword}
                  onChange={(e) => setEditPassword(e.target.value)}
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5]"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-300">
                  Lub token API <span className="text-slate-500">(zostaw puste, aby nie zmieniać)</span>
                </label>
                <input
                  type="password"
                  value={editToken}
                  onChange={(e) => setEditToken(e.target.value)}
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5]"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-300">
                  User ID <span className="text-slate-500">(opcjonalnie)</span>
                </label>
                <input
                  type="text"
                  value={editUserId}
                  onChange={(e) => setEditUserId(e.target.value)}
                  className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5]"
                />
              </div>
              <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-slate-300">
                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={editIncludeLiveTv}
                    onChange={(e) => setEditIncludeLiveTv(e.target.checked)}
                    className="rounded border-[#1D2E4E] bg-[#060A12] text-[#2563EB]"
                  />
                  TV na żywo
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={editIncludeMovies}
                    onChange={(e) => setEditIncludeMovies(e.target.checked)}
                    className="rounded border-[#1D2E4E] bg-[#060A12] text-[#2563EB]"
                  />
                  Filmy
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={editIncludeSeries}
                    onChange={(e) => setEditIncludeSeries(e.target.checked)}
                    className="rounded border-[#1D2E4E] bg-[#060A12] text-[#2563EB]"
                  />
                  Seriale (odcinki)
                </label>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="min-h-[36px] px-3.5 rounded-lg border border-[#1D2E4E] text-xs text-slate-300 hover:bg-[#101A2E]"
              >
                Anuluj
              </button>
              <button
                type="submit"
                disabled={editSaving}
                className="min-h-[36px] px-4 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-xs font-semibold text-white"
              >
                {editSaving ? 'Zapisywanie...' : 'Zapisz'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Generated M3U + Xtream modal */}
      {generatedModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#E6ECF5]">
                Dane IPTV / TiviMate — {generatedModal.login}
              </h3>
              <button
                type="button"
                onClick={() => setGeneratedModal(null)}
                className="text-slate-400 hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {generatedModal.xtream && (
              <div className="rounded-lg bg-[#060A12] border border-[#2563EB]/50 p-3.5 space-y-2">
                <div className="text-[11px] font-semibold text-[#93C5FD]">
                  Xtream Codes (zalecane do TiviMate — opisy filmów i sezony seriali)
                </div>
                {[
                  { label: 'Serwer', value: generatedModal.xtream.serverUrl },
                  { label: 'Login', value: generatedModal.xtream.username },
                  { label: 'Hasło', value: generatedModal.xtream.password },
                ].map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-400 shrink-0 w-14">{row.label}:</span>
                    <span className="font-mono text-[#E6ECF5] break-all flex-1">{row.value}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl(row.value, row.label.toLowerCase())}
                      className="px-2 py-1 rounded border border-[#1D2E4E] hover:bg-[#101A2E] text-slate-300 shrink-0"
                    >
                      {copiedUrl === row.value ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1.5">
              <div className="text-[11px] text-slate-400">Alternatywnie — zwykła lista M3U:</div>
              <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3 font-mono text-[11px] text-[#93C5FD] break-all">
                {generatedModal.m3uUrl}
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => void handleCopyUrl(generatedModal.m3uUrl)}
                className="min-h-[36px] px-4 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5"
              >
                {copiedUrl === generatedModal.m3uUrl ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    Skopiowano
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Kopiuj link M3U
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Usunąć serwer Jellyfin?"
          description={`Czy na pewno chcesz usunąć serwer „${deleteTarget.name}”? Linki M3U dla tego serwera przestaną działać.`}
          confirmLabel="Usuń serwer"
          destructive
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void handleDeleteConfirm()}
        />
      )}
    </div>
  );
}
