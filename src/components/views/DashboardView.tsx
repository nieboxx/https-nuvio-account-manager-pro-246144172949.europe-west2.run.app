import { ArrowRight, Plus, RefreshCw } from 'lucide-react';
import type { Account, ActiveTab, DashboardResponse } from '../../types';
import { formatDateTimePl, getEventTypeLabel } from '../../lib/format';
import { Countdown } from '../Countdown';
import { StatusText } from '../StatusText';

interface DashboardViewProps {
  data: DashboardResponse | null;
  loading: boolean;
  error: string;
  nowMs: number;
  checkingExpirations: boolean;
  onNavigate: (tab: ActiveTab, statusFilter?: string) => void;
  onCreateAccount: () => void;
  onSelectAccount: (account: Account) => void;
  onRenewAccount: (account: Account) => void;
  onCheckExpirations: () => void;
}

export function DashboardView({
  data,
  loading,
  error,
  nowMs,
  checkingExpirations,
  onNavigate,
  onCreateAccount,
  onSelectAccount,
  onRenewAccount,
  onCheckExpirations,
}: DashboardViewProps) {
  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-[108px] rounded-xl bg-[#0B1323] border border-[#1D2E4E] animate-pulse" />
          ))}
        </div>
        <div className="h-64 rounded-xl bg-[#0B1323] border border-[#1D2E4E] animate-pulse" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div role="alert" className="rounded-xl bg-red-950/40 border border-red-800/60 p-5 text-sm text-red-200">
        {error}
      </div>
    );
  }

  if (!data) return null;

  const {
    stats,
    expiringAccounts,
    activeCountdowns = [],
    latestExpiredAccount = null,
    recentLogs,
    integration,
  } = data;
  const primaryAccount = activeCountdowns[0] ?? expiringAccounts[0] ?? latestExpiredAccount ?? null;
  const otherCountdowns = activeCountdowns.slice(1, 4);

  const kpis = [
    {
      label: 'Wszystkie konta',
      value: stats.totalAccounts,
      sub: stats.suspendedAccounts > 0 ? `W tym ${stats.suspendedAccounts} zablok.` : 'Łącznie w bazie',
      filter: 'all',
      valueColor: 'text-[#E6ECF5]',
    },
    {
      label: 'Aktywne konta',
      value: stats.activeAccounts,
      sub: 'Z ważnym abonamentem',
      filter: 'active',
      valueColor: 'text-emerald-400',
    },
    {
      label: 'Kończą się (≤ 7 dni)',
      value: stats.expiringIn7Days,
      sub: 'Wymagają przedłużenia',
      filter: 'expiring_soon',
      valueColor: stats.expiringIn7Days > 0 ? 'text-amber-300' : 'text-[#E6ECF5]',
    },
    {
      label: 'Wygasłe konta',
      value: stats.expiredAccounts,
      sub:
        stats.pendingManualBlock > 0
          ? `${stats.pendingManualBlock} wymaga blokady ręcznej`
          : 'Po terminie ważności',
      filter: 'expired',
      valueColor: stats.expiredAccounts > 0 ? 'text-red-400' : 'text-[#E6ECF5]',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
            Przegląd systemu
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Statystyki kont Nuvio TV, wygasające abonamenty i ostatnie zdarzenia.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={checkingExpirations}
            onClick={onCheckExpirations}
            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] bg-[#0B1323] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-2 transition-colors whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingExpirations ? 'animate-spin' : ''}`} />
            Sprawdź wygaśnięcia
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

      {/* Live remaining time spotlight shown immediately on app launch (even when expired) */}
      {primaryAccount ? (
        <section
          className={`rounded-xl border p-4 sm:p-5 space-y-4 ${
            primaryAccount.status === 'expired'
              ? 'bg-red-950/25 border-red-800/60'
              : 'bg-[#0B1323] border-[#1D2E4E]'
          }`}
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <div
                className={`text-xs font-medium ${
                  primaryAccount.status === 'expired' ? 'text-red-300' : 'text-[#60A5FA]'
                }`}
              >
                {primaryAccount.status === 'expired'
                  ? 'Abonament wygasł — odliczanie zakończone'
                  : 'Pozostały czas (na żywo)'}
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-base">
                <span className="font-bold text-[#E6ECF5] truncate">{primaryAccount.login}</span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="font-mono text-xs text-slate-400">{primaryAccount.accountId}</span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <StatusText status={primaryAccount.status} isExpiringSoon={primaryAccount.isExpiringSoon} />
              </div>
              <div className="text-xs text-slate-400 font-mono tabular-nums">
                Koniec: {formatDateTimePl(primaryAccount.endDate)}
              </div>
            </div>

            <div className="w-full lg:w-[360px] shrink-0">
              <Countdown
                endDate={primaryAccount.endDate}
                status={primaryAccount.status}
                nowMs={nowMs}
                variant="expanded"
                onExpire={onCheckExpirations}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onSelectAccount(primaryAccount)}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 whitespace-nowrap"
              >
                Szczegóły
              </button>
              <button
                type="button"
                onClick={() => onRenewAccount(primaryAccount)}
                className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white whitespace-nowrap"
              >
                Przedłuż
              </button>
            </div>
          </div>

          {otherCountdowns.length > 0 && (
            <div className="pt-3 border-t border-[#1D2E4E] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {otherCountdowns.map((acc) => (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => onSelectAccount(acc)}
                  className="text-left rounded-lg bg-[#060A12] border border-[#1D2E4E] hover:border-[#2B4677] px-3 py-2 flex items-center justify-between gap-2 transition-colors"
                >
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-[#E6ECF5] truncate">{acc.login}</span>
                    <span className="block text-[11px] font-mono text-slate-500 truncate">{acc.accountId}</span>
                  </span>
                  <Countdown
                    endDate={acc.endDate}
                    status={acc.status}
                    nowMs={nowMs}
                    onExpire={onCheckExpirations}
                  />
                </button>
              ))}
            </div>
          )}
        </section>
      ) : stats.expiredAccounts > 0 ? (
        <section className="rounded-xl bg-red-950/35 border border-red-800/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-red-300">Brak aktywnego abonamentu</div>
            <div className="text-xs text-red-200/80 mt-0.5">
              Liczba wygasłych kont: {stats.expiredAccounts}. Przedłuż dostęp, aby wznowić odliczanie.
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('accounts', 'expired')}
            className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-red-800/70 hover:bg-red-950/60 text-xs font-medium text-red-200 whitespace-nowrap self-start sm:self-center"
          >
            Pokaż wygasłe
          </button>
        </section>
      ) : null}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {kpis.map((kpi) => (
          <button
            key={kpi.label}
            type="button"
            onClick={() => onNavigate('accounts', kpi.filter)}
            className="text-left rounded-xl bg-[#0B1323] border border-[#1D2E4E] hover:border-[#2B4677] p-4 sm:p-5 transition-colors focus-visible:outline-2 focus-visible:outline-[#3B82F6]"
          >
            <div className="text-xs font-medium text-slate-400">{kpi.label}</div>
            <div className={`mt-2 text-2xl sm:text-3xl font-bold font-mono tabular-nums ${kpi.valueColor}`}>
              {kpi.value}
            </div>
            <div className="mt-1.5 text-xs text-slate-500 truncate">{kpi.sub}</div>
          </button>
        ))}
      </div>

      {/* Integration status strip (honest adapter readout) */}
      <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-xs font-medium text-slate-400">Adapter integracyjny Nuvio TV</div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className={integration.configured ? 'text-[#60A5FA] font-semibold' : 'text-amber-300 font-semibold'}>
              {integration.statusLabel}
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-slate-400 text-xs">{integration.description}</span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('integration')}
          className="min-h-[38px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-[#93C5FD] flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 self-start sm:self-center"
        >
          Szczegóły adaptera
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Main 2-column content */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Expiring soon list */}
        <section className="xl:col-span-7 rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-[#1D2E4E] flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#E6ECF5]">
                Kończą się w ciągu 7 dni
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Bieżące odliczanie na żywo z czasem serwera
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('accounts', 'expiring_soon')}
              className="text-xs font-medium text-[#60A5FA] hover:text-[#93C5FD] whitespace-nowrap shrink-0"
            >
              Wszystkie
            </button>
          </div>

          {expiringAccounts.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <p className="text-sm text-slate-300 font-medium">
                {stats.totalAccounts === 0
                  ? 'Baza kont jest obecnie pusta'
                  : 'Brak kont kończących się w ciągu najbliższych 7 dni'}
              </p>
              <p className="text-xs text-slate-500 mt-1.5 max-w-sm mx-auto">
                {stats.totalAccounts === 0
                  ? 'Dodaj pierwsze konto użytkownika Nuvio TV, aby rozpocząć monitorowanie abonamentów.'
                  : 'Wszystkie aktywne subskrypcje mają jeszcze ponad 7 dni ważności.'}
              </p>
              {stats.totalAccounts === 0 && (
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
            <div className="divide-y divide-[#1D2E4E]">
              {expiringAccounts.map((account) => (
                <div
                  key={account.id}
                  className="px-5 py-3.5 hover:bg-[#101A2E]/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <button
                    type="button"
                    onClick={() => onSelectAccount(account)}
                    className="text-left min-w-0 flex-1"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-[#E6ECF5] truncate">
                        {account.login}
                      </span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="font-mono text-xs text-slate-400">{account.accountId}</span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <StatusText status={account.status} isExpiringSoon={account.isExpiringSoon} />
                    </div>
                    <div className="mt-1 flex items-center gap-3 text-xs text-slate-500">
                      <span>Koniec: {formatDateTimePl(account.endDate)}</span>
                    </div>
                  </button>

                  <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                    <Countdown
                      endDate={account.endDate}
                      status={account.status}
                      nowMs={nowMs}
                      onExpire={onCheckExpirations}
                    />
                    <button
                      type="button"
                      onClick={() => onRenewAccount(account)}
                      className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:border-[#3B82F6] hover:text-white text-xs font-medium text-[#93C5FD] transition-colors whitespace-nowrap"
                    >
                      Przedłuż
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Recent audit logs */}
        <section className="xl:col-span-5 rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-[#1D2E4E] flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#E6ECF5]">Ostatnie zdarzenia</h2>
              <p className="text-xs text-slate-400 mt-0.5">Dziennik działań administratora i systemu</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="text-xs font-medium text-[#60A5FA] hover:text-[#93C5FD] whitespace-nowrap shrink-0"
            >
              Historia
            </button>
          </div>

          {recentLogs.length === 0 ? (
            <div className="px-5 py-12 text-center text-xs text-slate-500">
              Brak zarejestrowanych zdarzeń.
            </div>
          ) : (
            <div className="divide-y divide-[#1D2E4E]">
              {recentLogs.map((log) => (
                <div key={log.id} className="px-5 py-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#93C5FD] truncate">
                      {getEventTypeLabel(log.eventType)}
                    </span>
                    <span className="font-mono text-slate-500 tabular-nums shrink-0">
                      {formatDateTimePl(log.createdAt)}
                    </span>
                  </div>
                  <p className="text-slate-300 leading-relaxed">{log.summary}</p>
                  <div className="text-slate-500">Wykonano przez: {log.actor}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
