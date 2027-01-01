import {
  Ban,
  CalendarPlus,
  CheckCircle2,
  Download,
  Eye,
  MonitorSmartphone,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { Account, DashboardStats } from '../../types';
import { formatDatePl, getIntegrationLabel } from '../../lib/format';
import { Countdown } from '../Countdown';
import { StatusText } from '../StatusText';

interface AccountsViewProps {
  accounts: Account[];
  stats: DashboardStats | null;
  loading: boolean;
  error: string;
  search: string;
  statusFilter: string;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  nowMs: number;
  exportingCsv: boolean;
  rotatingAccountId?: string | null;
  onSearchChange: (val: string) => void;
  onStatusFilterChange: (val: string) => void;
  onSortChange: (sortBy: string, sortDir: 'asc' | 'desc') => void;
  onCreateAccount: () => void;
  onQuickCreateAccount: () => void;
  onExportCsv: () => void;
  onViewAccount: (account: Account) => void;
  onEditAccount: (account: Account) => void;
  onRenewAccount: (account: Account) => void;
  onRotateAddonLink: (account: Account) => void;
  onToggleBlock: (account: Account) => void;
  onDeleteAccount: (account: Account) => void;
  onExpireDetected: () => void;
}

const FILTER_TABS = [
  { id: 'all', label: 'Wszystkie' },
  { id: 'active', label: 'Aktywne' },
  { id: 'expiring_soon', label: 'Kończące się' },
  { id: 'expired', label: 'Wygasłe' },
  { id: 'suspended', label: 'Zablokowane' },
] as const;

export function AccountsView({
  accounts,
  stats,
  loading,
  error,
  search,
  statusFilter,
  sortBy,
  sortDir,
  nowMs,
  exportingCsv,
  rotatingAccountId,
  onSearchChange,
  onStatusFilterChange,
  onSortChange,
  onCreateAccount,
  onQuickCreateAccount,
  onExportCsv,
  onViewAccount,
  onEditAccount,
  onRenewAccount,
  onRotateAddonLink,
  onToggleBlock,
  onDeleteAccount,
  onExpireDetected,
}: AccountsViewProps) {
  function countForFilter(id: string): number | null {
    if (!stats) return null;
    switch (id) {
      case 'all':
        return stats.totalAccounts;
      case 'active':
        return stats.activeAccounts;
      case 'expiring_soon':
        return stats.expiringIn7Days;
      case 'expired':
        return stats.expiredAccounts;
      case 'suspended':
        return stats.suspendedAccounts;
      default:
        return null;
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
            Konta Nuvio TV
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Zarządzanie użytkownikami, statusami abonamentów oraz eksport danych do CSV.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={exportingCsv || accounts.length === 0}
            onClick={onExportCsv}
            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] bg-[#0B1323] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-2 transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            {exportingCsv ? 'Eksportowanie...' : 'Eksport CSV'}
          </button>
          <button
            type="button"
            onClick={onQuickCreateAccount}
            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#2563EB]/70 bg-[#0D1A33] hover:bg-[#13264A] text-xs font-semibold text-[#93C5FD] flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Gotowe konto
          </button>
          <button
            type="button"
            onClick={onCreateAccount}
            className="min-h-[40px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Dodaj konto
          </button>
        </div>
      </div>

      {/* Filter & search toolbar */}
      <div className="space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Szukaj po loginie, identyfikatorze lub notatce..."
              aria-label="Szukaj kont"
              className="w-full min-h-[42px] pl-9 pr-3 py-2 rounded-lg bg-[#0B1323] border border-[#1D2E4E] text-sm text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="accounts-sort" className="text-xs text-slate-400 whitespace-nowrap">
              Sortuj:
            </label>
            <select
              id="accounts-sort"
              value={`${sortBy}:${sortDir}`}
              onChange={(e) => {
                const [col, dir] = e.target.value.split(':');
                onSortChange(col || 'end_date', dir === 'desc' ? 'desc' : 'asc');
              }}
              className="min-h-[40px] px-3 py-2 rounded-lg bg-[#0B1323] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
            >
              <option value="end_date:asc">Koniec abonamentu (najbliższe)</option>
              <option value="end_date:desc">Koniec abonamentu (najpóźniejsze)</option>
              <option value="login:asc">Login (A–Z)</option>
              <option value="login:desc">Login (Z–A)</option>
              <option value="created_at:desc">Ostatnio dodane</option>
            </select>
          </div>
        </div>

        {/* Interactive segmented filter buttons */}
        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0B1323] border border-[#1D2E4E] overflow-x-auto">
          {FILTER_TABS.map((tab) => {
            const active = statusFilter === tab.id;
            const count = countForFilter(tab.id);
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onStatusFilterChange(tab.id)}
                className={`min-h-[36px] px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                  active
                    ? 'bg-[#1A2D52] text-white'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-[#101A2E]'
                }`}
              >
                <span>{tab.label}</span>
                {count !== null && (
                  <span className={`font-mono tabular-nums ${active ? 'text-[#93C5FD]' : 'text-slate-500'}`}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Accounts List / Table */}
      <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        {loading && accounts.length === 0 ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-12 rounded-lg bg-[#101A2E] animate-pulse" />
            ))}
          </div>
        ) : accounts.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <h3 className="text-sm font-semibold text-[#E6ECF5]">
              {search || statusFilter !== 'all'
                ? 'Brak kont pasujących do kryteriów'
                : 'Brak zapisanych kont w bazie'}
            </h3>
            <p className="text-xs text-slate-400 mt-1.5 max-w-sm mx-auto">
              {search || statusFilter !== 'all'
                ? 'Zmień filtr statusu lub wyszukiwaną frazę.'
                : 'Dodaj pierwsze konto Nuvio TV, aby ustawić okres abonamentu i uruchomić odliczanie czasu.'}
            </p>
            {!search && statusFilter === 'all' && (
              <button
                type="button"
                onClick={onCreateAccount}
                className="mt-4 min-h-[40px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                Dodaj pierwsze konto
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Desktop compact table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#1D2E4E] text-xs font-medium text-slate-400 bg-[#09101D]">
                    <th className="py-3 px-4">Login</th>
                    <th className="py-3 px-4">ID konta</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Okres</th>
                    <th className="py-3 px-4">Pozostały czas</th>
                    <th className="py-3 px-4">Urządzenia</th>
                    <th className="py-3 px-4">Nuvio TV</th>
                    <th className="py-3 px-4 text-right">Akcje</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1D2E4E] text-sm">
                  {accounts.map((acc) => (
                    <tr
                      key={acc.id}
                      className="hover:bg-[#101A2E]/70 transition-colors"
                    >
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => onViewAccount(acc)}
                          className="font-semibold text-[#E6ECF5] hover:text-[#93C5FD] transition-colors text-left"
                        >
                          {acc.login}
                        </button>
                        {acc.notes && (
                          <div className="text-xs text-slate-500 truncate max-w-[200px] mt-0.5">
                            {acc.notes}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-300 tabular-nums whitespace-nowrap">
                        {acc.accountId}
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={acc.status} isExpiringSoon={acc.isExpiringSoon} />
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                        <div>{formatDatePl(acc.startDate)} – {formatDatePl(acc.endDate)}</div>
                      </td>
                      <td className="py-3 px-4">
                        <Countdown
                          endDate={acc.endDate}
                          status={acc.status}
                          nowMs={nowMs}
                          onExpire={onExpireDetected}
                        />
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {(() => {
                          const activeCount = acc.activeDevices ?? 0;
                          const maxCount = acc.maxDevices ?? 0;
                          const atLimit = maxCount > 0 && activeCount >= maxCount;
                          const toneClass = atLimit
                            ? 'text-amber-300'
                            : activeCount > 0
                              ? 'text-emerald-400'
                              : 'text-slate-500';
                          return (
                            <div
                              className={`inline-flex items-center gap-1.5 font-mono text-xs tabular-nums ${toneClass}`}
                              title={
                                maxCount > 0
                                  ? `Aktywne urządzenia w ostatnich 30 min: ${activeCount} z ${maxCount}`
                                  : `Aktywne urządzenia w ostatnich 30 min: ${activeCount} (bez limitu)`
                              }
                            >
                              <MonitorSmartphone className="w-3.5 h-3.5 shrink-0" />
                              <span>{maxCount > 0 ? `${activeCount} / ${maxCount}` : activeCount}</span>
                            </div>
                          );
                        })()}
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        <span
                          className={
                            acc.integrationStatus === 'pending_manual'
                              ? 'text-amber-300'
                              : acc.integrationStatus === 'synced'
                                ? 'text-emerald-400'
                                : 'text-slate-500'
                          }
                        >
                          {getIntegrationLabel(acc.integrationStatus)}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => onViewAccount(acc)}
                            title="Podgląd konta"
                            aria-label={`Podgląd konta ${acc.login}`}
                            className="w-8 h-8 rounded-md flex items-center justify-center text-slate-400 hover:text-[#E6ECF5] hover:bg-[#15223B] transition-colors"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRenewAccount(acc)}
                            title="Przedłuż abonament"
                            aria-label={`Przedłuż abonament ${acc.login}`}
                            className="w-8 h-8 rounded-md flex items-center justify-center text-[#60A5FA] hover:text-white hover:bg-[#2563EB]/30 transition-colors"
                          >
                            <CalendarPlus className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={rotatingAccountId === acc.id}
                            onClick={() => onRotateAddonLink(acc)}
                            title={
                              acc.hasActiveAddonLink
                                ? 'Rotuj link Nuvio (unieważnij stary i wygeneruj nowy)'
                                : 'Wygeneruj link Nuvio'
                            }
                            aria-label={`Rotuj link Nuvio dla ${acc.login}`}
                            className="w-8 h-8 rounded-md flex items-center justify-center text-[#93C5FD] hover:text-white hover:bg-[#2563EB]/30 transition-colors disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`w-4 h-4 ${rotatingAccountId === acc.id ? 'animate-spin' : ''}`}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => onEditAccount(acc)}
                            title="Edytuj konto"
                            aria-label={`Edytuj konto ${acc.login}`}
                            className="w-8 h-8 rounded-md flex items-center justify-center text-slate-400 hover:text-[#E6ECF5] hover:bg-[#15223B] transition-colors"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          {(acc.status === 'active' || acc.status === 'suspended') && (
                            <button
                              type="button"
                              onClick={() => onToggleBlock(acc)}
                              title={acc.status === 'active' ? 'Zablokuj konto' : 'Odblokuj konto'}
                              aria-label={`${acc.status === 'active' ? 'Zablokuj' : 'Odblokuj'} konto ${acc.login}`}
                              className={`w-8 h-8 rounded-md flex items-center justify-center transition-colors ${
                                acc.status === 'active'
                                  ? 'text-amber-400/90 hover:text-amber-300 hover:bg-amber-950/40'
                                  : 'text-emerald-400/90 hover:text-emerald-300 hover:bg-emerald-950/40'
                              }`}
                            >
                              {acc.status === 'active' ? (
                                <Ban className="w-4 h-4" />
                              ) : (
                                <CheckCircle2 className="w-4 h-4" />
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onDeleteAccount(acc)}
                            title="Usuń konto"
                            aria-label={`Usuń konto ${acc.login}`}
                            className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-red-400 hover:bg-red-950/40 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Android card list */}
            <div className="md:hidden divide-y divide-[#1D2E4E]">
              {accounts.map((acc) => (
                <div key={acc.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => onViewAccount(acc)}
                      className="text-left min-w-0 flex-1"
                    >
                      <div className="text-sm font-semibold text-[#E6ECF5] truncate">{acc.login}</div>
                      <div className="text-xs font-mono text-slate-400 mt-0.5 flex items-center gap-2 flex-wrap">
                        <span>{acc.accountId}</span>
                        <span aria-hidden="true">·</span>
                        <StatusText status={acc.status} isExpiringSoon={acc.isExpiringSoon} />
                      </div>
                    </button>
                    <Countdown
                      endDate={acc.endDate}
                      status={acc.status}
                      nowMs={nowMs}
                      onExpire={onExpireDetected}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500 font-mono tabular-nums">
                    <span>{formatDatePl(acc.startDate)} – {formatDatePl(acc.endDate)}</span>
                    {(() => {
                      const activeCount = acc.activeDevices ?? 0;
                      const maxCount = acc.maxDevices ?? 0;
                      const atLimit = maxCount > 0 && activeCount >= maxCount;
                      const toneClass = atLimit
                        ? 'text-amber-300'
                        : activeCount > 0
                          ? 'text-emerald-400'
                          : 'text-slate-500';
                      return (
                        <span className={`inline-flex items-center gap-1 ${toneClass}`}>
                          <MonitorSmartphone className="w-3.5 h-3.5 shrink-0" />
                          {maxCount > 0 ? `${activeCount}/${maxCount}` : activeCount}
                        </span>
                      );
                    })()}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onViewAccount(acc)}
                      className="min-h-[42px] rounded-lg border border-[#1D2E4E] text-xs font-medium text-slate-200 flex items-center justify-center gap-1"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Podgląd
                    </button>
                    <button
                      type="button"
                      onClick={() => onRenewAccount(acc)}
                      className="min-h-[42px] rounded-lg bg-[#2563EB] text-xs font-semibold text-white flex items-center justify-center gap-1"
                    >
                      <CalendarPlus className="w-3.5 h-3.5" />
                      Przedłuż
                    </button>
                    <button
                      type="button"
                      disabled={rotatingAccountId === acc.id}
                      onClick={() => onRotateAddonLink(acc)}
                      className="min-h-[42px] rounded-lg border border-[#2563EB]/60 text-xs font-medium text-[#93C5FD] flex items-center justify-center gap-1 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${rotatingAccountId === acc.id ? 'animate-spin' : ''}`}
                      />
                      {acc.hasActiveAddonLink ? 'Rotuj link' : 'Link Nuvio'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onEditAccount(acc)}
                      className="min-h-[42px] rounded-lg border border-[#1D2E4E] text-xs font-medium text-slate-200 flex items-center justify-center gap-1"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edytuj
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteAccount(acc)}
                      className="col-span-2 sm:col-span-1 min-h-[42px] rounded-lg border border-red-900/60 text-xs font-medium text-red-400 flex items-center justify-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Usuń
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
