import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  Clapperboard,
  Cloud,
  HardDrive,
  History,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  PlugZap,
  Plus,
  Puzzle,
  Server,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Tv,
  Users,
  X,
} from 'lucide-react';
import { onAuthStateChanged } from 'firebase/auth';
import type {
  Account,
  ActiveTab,
  AdminUser,
  DashboardResponse,
  DashboardStats,
} from './types';
import { auth, logOut } from './lib/firebase';
import { api, ApiError, setUnauthorizedHandler } from './lib/api';
import { BrandMark } from './components/BrandMark';
import { AuthGate } from './components/AuthGate';
import { AccountFormModal } from './components/AccountFormModal';
import { RenewModal } from './components/RenewModal';
import { AccountDetailModal } from './components/AccountDetailModal';
import { Countdown } from './components/Countdown';
import { ConfirmDialog } from './components/ConfirmDialog';
import {
  GeneratedAddonLinkModal,
  type GeneratedAddonLinkData,
} from './components/GeneratedAddonLinkModal';
import { QuickAccountModal } from './components/QuickAccountModal';
import { ClientPortal } from './components/ClientPortal';
import { DashboardView } from './components/views/DashboardView';
import { AccountsView } from './components/views/AccountsView';
import { HistoryView } from './components/views/HistoryView';
import { NotificationsView } from './components/views/NotificationsView';
import { ApiView } from './components/views/ApiView';
import { AddonView } from './components/views/AddonView';
import { WebdavView } from './components/views/WebdavView';
import { IptvView } from './components/views/IptvView';
import { VodView } from './components/views/VodView';
import { TorboxView } from './components/views/TorboxView';
import { GeneratorView } from './components/views/GeneratorView';
import { JellyfinView } from './components/views/JellyfinView';
import { ToolsView } from './components/views/ToolsView';
import { IntegrationView } from './components/views/IntegrationView';
import { SettingsView } from './components/views/SettingsView';

const NAV_ITEMS: Array<{ id: ActiveTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Pulpit', icon: LayoutDashboard },
  { id: 'accounts', label: 'Konta', icon: Users },
  { id: 'generator', label: 'Account Generator PRO', icon: Sparkles },
  { id: 'history', label: 'Historia', icon: History },
  { id: 'notifications', label: 'Powiadomienia', icon: Bell },
  { id: 'tools', label: 'Alerty, Limity i Kopia', icon: SlidersHorizontal },
  { id: 'webdav', label: 'WebDAV', icon: HardDrive },
  { id: 'iptv', label: 'IPTV', icon: Tv },
  { id: 'vod', label: 'VOD', icon: Clapperboard },
  { id: 'torbox', label: 'TorBox', icon: Cloud },
  { id: 'jellyfin', label: 'Jellyfin', icon: Server },
  { id: 'addon', label: 'Dodatek Nuvio', icon: Puzzle },
  { id: 'api', label: 'API', icon: KeyRound },
  { id: 'integration', label: 'Integracja Nuvio', icon: PlugZap },
  { id: 'settings', label: 'Ustawienia', icon: Settings },
];

export default function App() {
  const isClientPortalRoute =
    typeof window !== 'undefined' &&
    (window.location.pathname === '/klient' ||
      window.location.pathname === '/klient/' ||
      window.location.pathname === '/konto' ||
      window.location.pathname === '/konto/');

  if (isClientPortalRoute) {
    return <ClientPortal />;
  }

  return <AdminApp />;
}

function AdminApp() {
  const [authReady, setAuthReady] = useState(false);
  const [admin, setAdmin] = useState<AdminUser | null>(null);
  const [authError, setAuthError] = useState('');
  const [signedInEmail, setSignedInEmail] = useState<string | null>(null);
  const [envLoginEnabled, setEnvLoginEnabled] = useState(false);

  // Navigation & mobile drawer
  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Server-synchronized clock for accurate live countdowns
  const clockOffsetRef = useRef(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Data state
  const [dashboardData, setDashboardData] = useState<DashboardResponse | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashboardError, setDashboardError] = useState('');

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [accountsError, setAccountsError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sortBy, setSortBy] = useState('end_date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [checkingExpirations, setCheckingExpirations] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);

  // Modals
  const [accountModal, setAccountModal] = useState<{ mode: 'create' | 'edit'; account?: Account | null } | null>(null);
  const [renewTarget, setRenewTarget] = useState<Account | null>(null);
  const [detailAccountId, setDetailAccountId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Account | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [rotatingAccountId, setRotatingAccountId] = useState<string | null>(null);
  const [rotatedLinkModal, setRotatedLinkModal] = useState<GeneratedAddonLinkData | null>(null);
  const [quickAccountOpen, setQuickAccountOpen] = useState(false);

  // Toast feedback
  const [toast, setToast] = useState<{ id: number; text: string; tone: 'info' | 'error' } | null>(null);
  const expirationSweepRunningRef = useRef(false);

  const showToast = useCallback((text: string, tone: 'info' | 'error' = 'info') => {
    const id = Date.now();
    setToast({ id, text, tone });
    setTimeout(() => {
      setToast((prev) => (prev && prev.id === id ? null : prev));
    }, 4500);
  }, []);

  const syncServerClock = useCallback((serverTimeIso: string) => {
    const serverMs = Date.parse(serverTimeIso);
    if (!Number.isNaN(serverMs)) {
      clockOffsetRef.current = serverMs - Date.now();
      setNowMs(serverMs);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAdmin(null);
      setDashboardData(null);
      setAccounts([]);
      void logOut().catch(() => {
        // ignore sign out errors on expired session
      });
    });

    void api
      .getAuthStatus()
      .then((status) => {
        setEnvLoginEnabled(Boolean(status.envLoginEnabled));
      })
      .catch(() => {
        setEnvLoginEnabled(false);
      });

    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      if (!firebaseUser) {
        setSignedInEmail(null);
        setAuthError('');
        void api
          .me()
          .then((res) => {
            syncServerClock(res.serverTime);
            setAdmin(res.admin);
            setAuthError('');
          })
          .catch(() => {
            setAdmin(null);
          })
          .finally(() => {
            setAuthReady(true);
          });
        return;
      }

      setSignedInEmail(firebaseUser.email ?? firebaseUser.uid);
      setAuthError('');
      setAuthReady(false);

      void api
        .me()
        .then((res) => {
          syncServerClock(res.serverTime);
          setAdmin(res.admin);
          setAuthError('');
        })
        .catch((err) => {
          setAdmin(null);
          if (err instanceof ApiError) {
            setAuthError(err.message);
          } else {
            setAuthError('Nie udało się zweryfikować uprawnień administratora.');
          }
        })
        .finally(() => {
          setAuthReady(true);
        });
    });

    return () => {
      unsubscribe();
      setUnauthorizedHandler(null);
    };
  }, [syncServerClock]);

  // 1-second live countdown tick synced with server offset
  useEffect(() => {
    if (!admin) return;
    const interval = setInterval(() => {
      setNowMs(Date.now() + clockOffsetRef.current);
    }, 1000);
    return () => clearInterval(interval);
  }, [admin]);

  const fetchDashboard = useCallback(async () => {
    if (!admin) return;
    setDashboardLoading(true);
    setDashboardError('');
    try {
      const res = await api.getDashboard();
      setDashboardData(res);
      setStats(res.stats);
      setUnreadNotifications(res.stats.unreadNotifications);
      syncServerClock(res.serverTime);
      if (res.newlyExpiredCount > 0) {
        showToast(
          `Automatycznie wygasło ${res.newlyExpiredCount} ${res.newlyExpiredCount === 1 ? 'konto' : 'kont'}. Sprawdź powiadomienia.`
        );
      }
    } catch (err) {
      setDashboardError(err instanceof ApiError ? err.message : 'Nie udało się pobrać danych pulpitu.');
    } finally {
      setDashboardLoading(false);
    }
  }, [admin, syncServerClock, showToast]);

  const fetchAccounts = useCallback(async () => {
    if (!admin) return;
    setAccountsLoading(true);
    setAccountsError('');
    try {
      const res = await api.getAccounts({
        search: search.trim(),
        status: statusFilter,
        sort: sortBy,
        dir: sortDir,
      });
      setAccounts(res.accounts);
      setStats(res.stats);
      setUnreadNotifications(res.stats.unreadNotifications);
      syncServerClock(res.serverTime);
    } catch (err) {
      setAccountsError(err instanceof ApiError ? err.message : 'Nie udało się pobrać listy kont.');
    } finally {
      setAccountsLoading(false);
    }
  }, [admin, search, statusFilter, sortBy, sortDir, syncServerClock]);

  const refreshAllVisible = useCallback(() => {
    void fetchDashboard();
    void fetchAccounts();
  }, [fetchDashboard, fetchAccounts]);

  // Load initial data after login
  useEffect(() => {
    if (!admin) return;
    void fetchDashboard();
  }, [admin, fetchDashboard]);

  // Debounced accounts fetch on filter/search change
  useEffect(() => {
    if (!admin) return;
    const timer = setTimeout(() => {
      void fetchAccounts();
    }, 180);
    return () => clearTimeout(timer);
  }, [admin, fetchAccounts]);

  // Periodic background expiration check while admin panel stays open
  useEffect(() => {
    if (!admin) return;
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchDashboard();
      }
    }, 60_000);
    return () => clearInterval(interval);
  }, [admin, fetchDashboard]);

  const handleCheckExpirations = useCallback(async () => {
    if (!admin || expirationSweepRunningRef.current) return;
    expirationSweepRunningRef.current = true;
    setCheckingExpirations(true);
    try {
      const res = await api.checkExpirations();
      syncServerClock(res.serverTime);
      setStats(res.stats);
      setUnreadNotifications(res.stats.unreadNotifications);
      if (res.expiredCount > 0) {
        showToast(`Oznaczono jako wygasłe: ${res.expiredCount}. Zapisano powiadomienie i historię.`);
      } else {
        showToast('Wszystkie aktywne abonamenty są aktualne.');
      }
      void fetchDashboard();
      void fetchAccounts();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Błąd sprawdzania wygaśnięć.', 'error');
    } finally {
      setCheckingExpirations(false);
      expirationSweepRunningRef.current = false;
    }
  }, [admin, syncServerClock, showToast, fetchDashboard, fetchAccounts]);

  function handleNavigate(tab: ActiveTab, nextStatusFilter?: string) {
    if (nextStatusFilter) {
      setStatusFilter(nextStatusFilter);
    }
    setActiveTab(tab);
    setMobileMenuOpen(false);
  }

  async function handleLogout() {
    try {
      await api.logoutSession();
    } catch {
      // Ignore logout errors
    }
    try {
      await logOut();
    } catch {
      // Clear local session regardless
    }
    setAdmin(null);
    setSignedInEmail(null);
    setDashboardData(null);
    setAccounts([]);
    setDetailAccountId(null);
    setMobileMenuOpen(false);
  }

  async function handleExportCsv() {
    setExportingCsv(true);
    try {
      await api.exportAccountsCsv({ search: search.trim(), status: statusFilter });
      showToast('Wyeksportowano listę kont do pliku CSV.');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Eksport CSV nie powiódł się.', 'error');
    } finally {
      setExportingCsv(false);
    }
  }

  async function handleToggleBlock(account: Account) {
    const target: 'active' | 'suspended' = account.status === 'active' ? 'suspended' : 'active';
    try {
      await api.changeAccountStatus(account.id, {
        status: target,
        reason: target === 'suspended' ? 'Blokada ręczna z listy kont' : 'Odblokowanie z listy kont',
      });
      showToast(
        target === 'suspended'
          ? `Zablokowano konto ${account.login}.`
          : `Odblokowano konto ${account.login}.`
      );
      refreshAllVisible();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Nie udało się zmienić statusu konta.', 'error');
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await api.deleteAccount(deleteTarget.id);
      const removedLogin = deleteTarget.login;
      if (detailAccountId === deleteTarget.id) {
        setDetailAccountId(null);
      }
      setDeleteTarget(null);
      showToast(`Usunięto konto ${removedLogin}.`);
      refreshAllVisible();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Nie udało się usunąć konta.', 'error');
    } finally {
      setDeleteBusy(false);
    }
  }

  async function handleRotateAddonLink(account: Account) {
    setRotatingAccountId(account.id);
    try {
      const res = await api.generateAddonLink(account.id, undefined, true);
      setRotatedLinkModal({
        login: res.accountLogin,
        accountId: res.accountId,
        allInOneManifestUrl:
          res.allInOneManifestUrl || res.manifestUrl.replace(/\/manifest\.json$/, '/all/manifest.json'),
        manifestUrl: res.manifestUrl,
        webdavManifestUrl: res.webdavManifestUrl,
        proxyLinks: res.proxyLinks || [],
        isPrivatePreviewHost: res.isPrivatePreviewHost,
        rotated: true,
        revokedCount: res.revokedCount ?? 0,
      });
      showToast(
        res.revokedCount && res.revokedCount > 0
          ? `Zrotowano link dla ${account.login} (unieważniono poprzednie: ${res.revokedCount}).`
          : `Wygenerowano nowy link dla ${account.login}.`,
      );
      refreshAllVisible();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Nie udało się zrotować linku konta.', 'error');
    } finally {
      setRotatingAccountId(null);
    }
  }

  // Boot loading
  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#060A12] text-[#E6ECF5] flex items-center justify-center p-6">
        <div className="max-w-sm w-full text-center space-y-4">
          <div className="flex justify-center">
            <BrandMark />
          </div>
          <p className="text-sm text-slate-400">Weryfikowanie sesji...</p>
        </div>
      </div>
    );
  }

  // Unauthenticated gate (optional env-admin password login + Google Sign-In)
  if (!admin) {
    return (
      <AuthGate
        externalError={authError}
        signedInEmail={signedInEmail}
        envLoginEnabled={envLoginEnabled}
        onClearError={() => setAuthError('')}
        onPasswordLogin={(nextAdmin, serverTime) => {
          syncServerClock(serverTime);
          setAdmin(nextAdmin);
          setAuthError('');
        }}
      />
    );
  }

  const currentTabTitle = NAV_ITEMS.find((item) => item.id === activeTab)?.label || 'Pulpit';

  return (
    <div className="min-h-screen bg-[#060A12] text-[#E6ECF5] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-[252px] lg:shrink-0 bg-[#09101D] border-r border-[#1D2E4E] sticky top-0 h-screen">
        <div className="h-[60px] px-5 flex items-center border-b border-[#1D2E4E]">
          <BrandMark />
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Nawigacja główna">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`w-full min-h-[42px] px-3 py-2 rounded-lg flex items-center justify-between gap-2 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#12203B] text-white'
                    : 'text-slate-400 hover:text-[#E6ECF5] hover:bg-[#0E182B]'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#3B82F6]' : 'text-slate-500'}`} />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'notifications' && unreadNotifications > 0 && (
                  <span className="font-mono text-xs font-semibold text-[#60A5FA] tabular-nums">
                    {unreadNotifications}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#1D2E4E] space-y-2">
          <div className="px-3 py-2">
            <div className="text-xs font-semibold text-[#E6ECF5] truncate">{admin.username}</div>
            <div className="text-[11px] text-slate-500">Administrator</div>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="w-full min-h-[40px] px-3 py-2 rounded-lg flex items-center gap-2.5 text-xs font-medium text-slate-400 hover:text-red-300 hover:bg-red-950/30 transition-colors"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            Wyloguj się
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/75"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[272px] max-w-[85vw] bg-[#09101D] border-r border-[#1D2E4E] flex flex-col h-full">
            <div className="h-[56px] px-4 flex items-center justify-between border-b border-[#1D2E4E]">
              <BrandMark />
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Zamknij menu"
                className="w-10 h-10 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavigate(item.id)}
                    className={`w-full min-h-[46px] px-3.5 py-2.5 rounded-lg flex items-center justify-between text-sm font-medium transition-colors ${
                      active ? 'bg-[#12203B] text-white' : 'text-slate-300 hover:bg-[#0E182B]'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Icon className={`w-4 h-4 ${active ? 'text-[#3B82F6]' : 'text-slate-500'}`} />
                      {item.label}
                    </span>
                    {item.id === 'notifications' && unreadNotifications > 0 && (
                      <span className="font-mono text-xs font-semibold text-[#60A5FA] tabular-nums">
                        {unreadNotifications}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-[#1D2E4E]">
              <div className="px-3 py-1.5 mb-1">
                <div className="text-xs font-semibold text-[#E6ECF5] truncate">{admin.username}</div>
                <div className="text-[11px] text-slate-500">Administrator</div>
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="w-full min-h-[44px] px-3 rounded-lg flex items-center gap-2.5 text-sm font-medium text-red-300 hover:bg-red-950/40"
              >
                <LogOut className="w-4 h-4" />
                Wyloguj się
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar (compact 56px mobile, 60px desktop — strictly under 15% mobile cap) */}
        <header className="sticky top-0 z-30 h-[56px] lg:h-[60px] bg-[#09101D]/95 backdrop-blur-sm border-b border-[#1D2E4E] px-4 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Otwórz menu"
              className="lg:hidden w-10 h-10 -ml-2 rounded-lg flex items-center justify-center text-slate-300 hover:text-white shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden sm:inline text-slate-500 whitespace-nowrap">Panel administracyjny</span>
              <span className="hidden sm:inline text-slate-600" aria-hidden="true">/</span>
              <span className="font-semibold text-[#E6ECF5] truncate">{currentTabTitle}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            {(() => {
              const headerAccount =
                dashboardData?.activeCountdowns?.[0] ??
                dashboardData?.expiringAccounts?.[0] ??
                dashboardData?.latestExpiredAccount ??
                null;
              if (!headerAccount) return null;
              return (
                <button
                  type="button"
                  onClick={() => setDetailAccountId(headerAccount.id)}
                  title={`${headerAccount.login} (${headerAccount.accountId})`}
                  className="hidden sm:flex min-h-[36px] px-3 py-1 rounded-lg bg-[#060A12] border border-[#1D2E4E] hover:border-[#2B4677] items-center gap-2 text-xs transition-colors whitespace-nowrap"
                >
                  <span className="text-slate-400 max-w-[120px] truncate">{headerAccount.login}</span>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <Countdown
                    endDate={headerAccount.endDate}
                    status={headerAccount.status}
                    nowMs={nowMs}
                    onExpire={() => void handleCheckExpirations()}
                  />
                </button>
              );
            })()}

            <button
              type="button"
              onClick={() => handleNavigate('notifications')}
              aria-label="Powiadomienia"
              className="min-h-[38px] px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white hover:bg-[#101A2E] transition-colors whitespace-nowrap"
            >
              <Bell className="w-4 h-4 text-slate-400" />
              {unreadNotifications > 0 && (
                <span className="font-mono text-[#60A5FA] font-semibold tabular-nums">
                  {unreadNotifications}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setAccountModal({ mode: 'create' })}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              <span className="hidden sm:inline">Nowe konto</span>
              <span className="sm:hidden">Dodaj</span>
            </button>
          </div>
        </header>

        <main className="flex-1 w-full max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8">
          {activeTab === 'dashboard' && (
            <DashboardView
              data={dashboardData}
              loading={dashboardLoading}
              error={dashboardError}
              nowMs={nowMs}
              checkingExpirations={checkingExpirations}
              onNavigate={handleNavigate}
              onCreateAccount={() => setAccountModal({ mode: 'create' })}
              onSelectAccount={(acc) => setDetailAccountId(acc.id)}
              onRenewAccount={(acc) => setRenewTarget(acc)}
              onCheckExpirations={() => void handleCheckExpirations()}
            />
          )}

          {activeTab === 'accounts' && (
            <AccountsView
              accounts={accounts}
              stats={stats}
              loading={accountsLoading}
              error={accountsError}
              search={search}
              statusFilter={statusFilter}
              sortBy={sortBy}
              sortDir={sortDir}
              nowMs={nowMs}
              exportingCsv={exportingCsv}
              rotatingAccountId={rotatingAccountId}
              onSearchChange={setSearch}
              onStatusFilterChange={setStatusFilter}
              onSortChange={(col, dir) => {
                setSortBy(col);
                setSortDir(dir);
              }}
              onCreateAccount={() => setAccountModal({ mode: 'create' })}
              onQuickCreateAccount={() => setQuickAccountOpen(true)}
              onExportCsv={() => void handleExportCsv()}
              onViewAccount={(acc) => setDetailAccountId(acc.id)}
              onEditAccount={(acc) => setAccountModal({ mode: 'edit', account: acc })}
              onRenewAccount={(acc) => setRenewTarget(acc)}
              onRotateAddonLink={(acc) => void handleRotateAddonLink(acc)}
              onToggleBlock={(acc) => void handleToggleBlock(acc)}
              onDeleteAccount={(acc) => setDeleteTarget(acc)}
              onExpireDetected={() => void handleCheckExpirations()}
            />
          )}

          {activeTab === 'generator' && (
            <GeneratorView
              onToast={showToast}
              onAccountSaved={refreshAllVisible}
            />
          )}

          {activeTab === 'history' && <HistoryView />}

          {activeTab === 'notifications' && (
            <NotificationsView onUnreadCountChange={setUnreadNotifications} />
          )}

          {activeTab === 'tools' && <ToolsView onToast={showToast} />}

          {activeTab === 'webdav' && <WebdavView onToast={showToast} />}

          {activeTab === 'iptv' && (
            <IptvView
              onCreateAccount={() => setAccountModal({ mode: 'create' })}
              onToast={showToast}
            />
          )}

          {activeTab === 'vod' && (
            <VodView
              onCreateAccount={() => setAccountModal({ mode: 'create' })}
              onToast={showToast}
            />
          )}

          {activeTab === 'torbox' && (
            <TorboxView
              onCreateAccount={() => setAccountModal({ mode: 'create' })}
              onToast={showToast}
            />
          )}

          {activeTab === 'jellyfin' && (
            <JellyfinView
              onCreateAccount={() => setAccountModal({ mode: 'create' })}
              onToast={showToast}
            />
          )}

          {activeTab === 'addon' && (
            <AddonView
              onCreateAccount={() => setAccountModal({ mode: 'create' })}
              onToast={showToast}
            />
          )}

          {activeTab === 'api' && <ApiView onToast={showToast} />}

          {activeTab === 'integration' && (
            <IntegrationView
              onSelectAccount={(acc) => setDetailAccountId(acc.id)}
              onToast={showToast}
            />
          )}

          {activeTab === 'settings' && <SettingsView admin={admin} />}
        </main>
      </div>

      {/* Modals */}
      {accountModal && (
        <AccountFormModal
          mode={accountModal.mode}
          account={accountModal.account}
          onClose={() => setAccountModal(null)}
          onSaved={(msg) => {
            showToast(msg);
            refreshAllVisible();
          }}
        />
      )}

      {renewTarget && (
        <RenewModal
          account={renewTarget}
          onClose={() => setRenewTarget(null)}
          onRenewed={(msg) => {
            showToast(msg);
            refreshAllVisible();
          }}
        />
      )}

      {detailAccountId && (
        <AccountDetailModal
          accountId={detailAccountId}
          nowMs={nowMs}
          onClose={() => setDetailAccountId(null)}
          onEdit={(acc) => {
            setDetailAccountId(null);
            setAccountModal({ mode: 'edit', account: acc });
          }}
          onRenew={(acc) => {
            setDetailAccountId(null);
            setRenewTarget(acc);
          }}
          onDeleteRequest={(acc) => setDeleteTarget(acc)}
          onStatusUpdated={(msg) => showToast(msg)}
          onRefreshTrigger={refreshAllVisible}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          title={`Usunąć konto ${deleteTarget.login}?`}
          description={`Konto ${deleteTarget.accountId} zostanie trwale usunięte z listy aktywnych kont. Historia operacji pozostanie zachowana w dzienniku.`}
          confirmLabel="Usuń konto"
          destructive
          busy={deleteBusy}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void handleConfirmDelete()}
        />
      )}

      {rotatedLinkModal && (
        <GeneratedAddonLinkModal
          data={rotatedLinkModal}
          onClose={() => setRotatedLinkModal(null)}
          onCopySuccess={() => showToast('Skopiowano nowy link manifest.json do schowka.')}
          onCopyError={() => showToast('Nie udało się skopiować automatycznie. Zaznacz link ręcznie.', 'error')}
        />
      )}

      {quickAccountOpen && (
        <QuickAccountModal
          onClose={() => setQuickAccountOpen(false)}
          onCreated={(msg) => {
            showToast(msg);
            refreshAllVisible();
          }}
        />
      )}

      {/* Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-4 right-4 left-4 sm:left-auto sm:max-w-sm z-[70] rounded-lg border px-4 py-3 text-xs font-medium shadow-lg ${
            toast.tone === 'error'
              ? 'bg-red-950 border-red-700 text-red-100'
              : 'bg-[#101A2E] border-[#2563EB]/60 text-[#E6ECF5]'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
