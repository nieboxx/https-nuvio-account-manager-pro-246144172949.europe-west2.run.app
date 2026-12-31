import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Film,
  Folder,
  FolderOpen,
  HardDrive,
  Plus,
  Power,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { WebdavEntry, WebdavServer } from '../../types';
import { api, ApiError } from '../../lib/api';
import { ConfirmDialog } from '../ConfirmDialog';

interface WebdavViewProps {
  onToast: (message: string, tone?: 'info' | 'error') => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function WebdavView({ onToast }: WebdavViewProps) {
  const [servers, setServers] = useState<WebdavServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WebdavServer | null>(null);

  // Add server form
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [creating, setCreating] = useState(false);

  // File browser
  const [browseServer, setBrowseServer] = useState<WebdavServer | null>(null);
  const [browsePath, setBrowsePath] = useState('/');
  const [browseEntries, setBrowseEntries] = useState<WebdavEntry[]>([]);
  const [browseLoading, setBrowseLoading] = useState(false);

  const loadServers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.getWebdavServers();
      setServers(res.servers);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać listy serwerów WebDAV.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  const openFolder = useCallback(
    async (server: WebdavServer, path: string, refresh = false) => {
      setBrowseServer(server);
      setBrowsePath(path);
      setBrowseLoading(true);
      try {
        const res = await api.browseWebdavServer(server.id, path, refresh);
        setBrowseEntries(res.entries);
      } catch (err) {
        onToast(err instanceof ApiError ? err.message : 'Nie udało się otworzyć katalogu WebDAV.', 'error');
        setBrowseEntries([]);
      } finally {
        setBrowseLoading(false);
      }
    },
    [onToast],
  );

  async function handleAddServer(event: FormEvent) {
    event.preventDefault();
    setCreating(true);
    try {
      const res = await api.createWebdavServer({
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        username: username.trim(),
        password,
        isEnabled: true,
      });
      setName('');
      setBaseUrl('');
      setUsername('');
      setPassword('');
      setShowPassword(false);
      onToast(`Dodano serwer WebDAV „${res.server.name}” (${res.entriesCount} pozycji, ${res.latencyMs} ms).`);
      await loadServers();
      void openFolder(res.server, '/');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się dodać serwera WebDAV.', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function handleTest(server: WebdavServer) {
    setBusyId(server.id);
    try {
      const res = await api.testWebdavServer(server.id);
      onToast(`Połączenie OK z „${server.name}” (${res.entriesCount} pozycji, ${res.latencyMs} ms).`);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Błąd połączenia z serwerem WebDAV.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggle(server: WebdavServer) {
    setBusyId(server.id);
    try {
      await api.updateWebdavServer(server.id, { isEnabled: !server.isEnabled });
      onToast(server.isEnabled ? `Wyłączono „${server.name}”.` : `Włączono „${server.name}”.`);
      await loadServers();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zmienić statusu serwera.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteConfirmed() {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    try {
      await api.deleteWebdavServer(deleteTarget.id);
      if (browseServer?.id === deleteTarget.id) {
        setBrowseServer(null);
        setBrowseEntries([]);
      }
      onToast(`Usunięto serwer WebDAV „${deleteTarget.name}”.`);
      setDeleteTarget(null);
      await loadServers();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się usunąć serwera WebDAV.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  function getParentPath(path: string): string {
    const clean = path.replace(/\/+$/, '');
    const lastSlash = clean.lastIndexOf('/');
    if (lastSlash <= 0) return '/';
    return `${clean.slice(0, lastSlash)}/`;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-[#E6ECF5]">Dodatek WebDAV</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Podłącz dysk lub serwer WebDAV (Nextcloud, Hetzner Storage Box, TorBox/Debrid-Link/Real-Debrid WebDAV, rclone). Aktywne serwery automatycznie trafiają do wspólnego linku <strong className="text-slate-200">Nuvio AIO &amp; Stream</strong>.
          </p>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Add WebDAV Server */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-[#E6ECF5]">Dodaj serwer WebDAV</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Połączenie jest sprawdzane przed zapisaniem, a hasło jest szyfrowane po stronie serwera (nigdy nie trafia do linku w Nuvio).
          </p>
        </div>

        <form onSubmit={handleAddServer} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label htmlFor="webdav-name" className="block text-xs font-medium text-slate-300 mb-1">
                Nazwa
              </label>
              <input
                id="webdav-name"
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="np. Mój dysk WebDAV"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            <div>
              <label htmlFor="webdav-url" className="block text-xs font-medium text-slate-300 mb-1">
                Adres WebDAV (URL)
              </label>
              <input
                id="webdav-url"
                type="url"
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://dav.dostawca.pl/filmy/"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label htmlFor="webdav-user" className="block text-xs font-medium text-slate-300 mb-1">
                Login (opcjonalnie)
              </label>
              <input
                id="webdav-user"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Nazwa użytkownika WebDAV"
                autoComplete="off"
                className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            <div>
              <label htmlFor="webdav-pass" className="block text-xs font-medium text-slate-300 mb-1">
                Hasło (opcjonalnie)
              </label>
              <div className="relative">
                <input
                  id="webdav-pass"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Hasło / token WebDAV"
                  autoComplete="new-password"
                  className="w-full min-h-[38px] pl-3 pr-10 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Ukryj hasło' : 'Pokaż hasło'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-[#E6ECF5]"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-[11px] text-slate-500">
              Obsługuje pliki <span className="font-mono">.mp4, .mkv, .avi, .mov, .webm, .ts, .m2ts</span> oraz przewijanie (HTTP Range).
            </span>
            <button
              type="submit"
              disabled={creating}
              className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              {creating ? 'Sprawdzanie...' : 'Dodaj serwer WebDAV'}
            </button>
          </div>
        </form>
      </section>

      {/* Servers List */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E]">
          <h2 className="text-sm font-semibold text-[#E6ECF5]">
            Podłączone serwery ({servers.length})
          </h2>
        </div>

        {loading ? (
          <div className="p-5 space-y-3">
            {[1, 2].map((i) => (
              <div key={i} className="h-14 rounded-lg bg-[#101A2E] animate-pulse" />
            ))}
          </div>
        ) : servers.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-2">
            <div className="w-10 h-10 rounded-lg bg-[#101A2E] border border-[#1D2E4E] flex items-center justify-center mx-auto text-[#60A5FA]">
              <HardDrive className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-semibold text-[#E6ECF5]">Brak serwerów WebDAV</h3>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Dodaj swój pierwszy serwer powyżej, aby przeglądać i odtwarzać pliki wideo bezpośrednio w Nuvio.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {servers.map((srv) => {
              const selected = browseServer?.id === srv.id;
              return (
                <div
                  key={srv.id}
                  className={`p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition-colors ${
                    selected ? 'bg-[#101C33]/70' : 'hover:bg-[#0D172B]/50'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-sm">
                      <span className="font-semibold text-[#E6ECF5]">{srv.name}</span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className={`text-xs font-medium ${srv.isEnabled ? 'text-emerald-400' : 'text-slate-500'}`}>
                        {srv.isEnabled ? 'Aktywny' : 'Wyłączony'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 font-mono truncate">
                      {srv.baseUrl}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {srv.username ? `Login: ${srv.username}` : 'Bez logowania'}
                      {srv.hasPassword ? ' • Hasło zapisane (zaszyfrowane)' : ''}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void openFolder(srv, '/')}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                        selected
                          ? 'bg-[#2563EB] text-white'
                          : 'border border-[#1D2E4E] hover:bg-[#101A2E] text-slate-200'
                      }`}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      Pliki
                    </button>
                    <button
                      type="button"
                      disabled={busyId === srv.id}
                      onClick={() => void handleTest(srv)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-emerald-300 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Testuj
                    </button>
                    <button
                      type="button"
                      disabled={busyId === srv.id}
                      onClick={() => void handleToggle(srv)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                    >
                      <Power className="w-3.5 h-3.5" />
                      {srv.isEnabled ? 'Wyłącz' : 'Włącz'}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === srv.id}
                      onClick={() => setDeleteTarget(srv)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-red-900/60 hover:bg-red-950/40 text-xs font-medium text-red-400 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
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

      {/* In-Panel File Browser */}
      {browseServer && (
        <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#1D2E4E] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {browsePath !== '/' && (
                <button
                  type="button"
                  onClick={() => void openFolder(browseServer, getParentPath(browsePath))}
                  className="p-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-slate-300"
                  aria-label="Folder nadrzędny"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
              )}
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[#E6ECF5] truncate">
                  {browseServer.name}
                </div>
                <div className="text-[11px] font-mono text-slate-400 truncate">
                  {browsePath}
                </div>
              </div>
            </div>
            <button
              type="button"
              disabled={browseLoading}
              onClick={() => void openFolder(browseServer, browsePath, true)}
              className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${browseLoading ? 'animate-spin' : ''}`} />
              Odśwież
            </button>
          </div>

          {browseLoading ? (
            <div className="p-5 space-y-2">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-10 rounded-lg bg-[#101A2E] animate-pulse" />
              ))}
            </div>
          ) : browseEntries.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              Brak folderów ani obsługiwanych plików wideo w tym katalogu.
            </div>
          ) : (
            <div className="divide-y divide-[#1D2E4E]">
              {browseEntries.map((entry) => (
                <div
                  key={entry.path}
                  className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-[#0D172B]/50"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {entry.isDir ? (
                      <Folder className="w-4 h-4 text-[#60A5FA] shrink-0" />
                    ) : (
                      <Film className="w-4 h-4 text-emerald-400 shrink-0" />
                    )}
                    {entry.isDir ? (
                      <button
                        type="button"
                        onClick={() => void openFolder(browseServer, entry.path)}
                        className="text-xs font-medium text-[#E6ECF5] hover:text-[#60A5FA] truncate text-left"
                      >
                        {entry.name}
                      </button>
                    ) : (
                      <span className="text-xs text-[#E6ECF5] truncate">{entry.name}</span>
                    )}
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 shrink-0">
                    {entry.isDir ? 'Folder' : formatBytes(entry.size)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Usuń serwer WebDAV"
          description={`Czy na pewno chcesz usunąć serwer „${deleteTarget.name}”?`}
          confirmLabel="Usuń"
          destructive
          busy={busyId === deleteTarget.id}
          onConfirm={() => void handleDeleteConfirmed()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
