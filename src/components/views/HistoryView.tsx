import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import type { AuditLog, SubscriptionHistoryItem } from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl, formatDaysPl, getEventTypeLabel } from '../../lib/format';

export function HistoryView() {
  const [subTab, setSubTab] = useState<'subscriptions' | 'audit'>('subscriptions');
  const [search, setSearch] = useState('');
  const [eventType, setEventType] = useState('all');
  const [subscriptionHistory, setSubscriptionHistory] = useState<SubscriptionHistoryItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const res = await api.getHistory({ search: search.trim(), eventType });
        if (!active) return;
        setSubscriptionHistory(res.subscriptionHistory);
        setAuditLogs(res.auditLogs);
      } catch (err) {
        if (!active) return;
        setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać historii.');
      } finally {
        if (active) setLoading(false);
      }
    }, 200);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [search, eventType]);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
          Historia zmian i abonamentów
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Pełny rejestr przedłużeń, wygaśnięć oraz działań administratora zapisany w bazie danych.
        </p>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#0B1323] border border-[#1D2E4E] self-start">
          <button
            type="button"
            onClick={() => setSubTab('subscriptions')}
            className={`min-h-[36px] px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'subscriptions'
                ? 'bg-[#1A2D52] text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Historia abonamentów
          </button>
          <button
            type="button"
            onClick={() => setSubTab('audit')}
            className={`min-h-[36px] px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'audit'
                ? 'bg-[#1A2D52] text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Dziennik zdarzeń
          </button>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filtruj po loginie lub akcji..."
              className="w-full sm:w-64 min-h-[40px] pl-9 pr-3 py-2 rounded-lg bg-[#0B1323] border border-[#1D2E4E] text-sm text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none"
            />
          </div>

          {subTab === 'audit' && (
            <select
              value={eventType}
              onChange={(e) => setEventType(e.target.value)}
              className="min-h-[40px] px-3 py-2 rounded-lg bg-[#0B1323] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
            >
              <option value="all">Wszystkie zdarzenia</option>
              <option value="ACCOUNT_CREATED">Dodanie konta</option>
              <option value="ACCOUNT_UPDATED">Edycja konta</option>
              <option value="SUBSCRIPTION_RENEWED">Odnowienie abonamentu</option>
              <option value="AUTO_EXPIRE">Automatyczne wygaśnięcie</option>
              <option value="STATUS_CHANGED">Zmiana statusu</option>
              <option value="ACCOUNT_DELETED">Usunięcie konta</option>
              <option value="CSV_EXPORT">Eksport CSV</option>
              <option value="ADMIN_LOGIN">Logowanie administratora</option>
            </select>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-12 rounded-lg bg-[#101A2E] animate-pulse" />
            ))}
          </div>
        ) : subTab === 'subscriptions' ? (
          subscriptionHistory.length === 0 ? (
            <div className="px-6 py-14 text-center text-sm text-slate-400">
              Brak wpisów w historii abonamentów.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#1D2E4E] text-xs font-medium text-slate-400 bg-[#09101D]">
                    <th className="py-3 px-4">Data</th>
                    <th className="py-3 px-4">Konto</th>
                    <th className="py-3 px-4">Operacja</th>
                    <th className="py-3 px-4">Okres</th>
                    <th className="py-3 px-4">Nowy termin</th>
                    <th className="py-3 px-4">Wykonał</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1D2E4E] text-xs sm:text-sm">
                  {subscriptionHistory.map((item) => (
                    <tr key={item.id} className="hover:bg-[#101A2E]/60 transition-colors">
                      <td className="py-3 px-4 font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                        {formatDateTimePl(item.createdAt)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-semibold text-[#E6ECF5]">{item.accountLogin}</div>
                        <div className="font-mono text-xs text-slate-500">{item.accountCode}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-200">{item.action}</td>
                      <td className="py-3 px-4 text-slate-300 tabular-nums whitespace-nowrap">
                        {item.durationDays ? formatDaysPl(item.durationDays) : '—'}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-[#93C5FD] tabular-nums whitespace-nowrap">
                        {formatDateTimePl(item.newEndDate)}
                      </td>
                      <td className="py-3 px-4 text-slate-400 whitespace-nowrap">{item.performedBy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : auditLogs.length === 0 ? (
          <div className="px-6 py-14 text-center text-sm text-slate-400">
            Brak zdarzeń w dzienniku.
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {auditLogs.map((log) => (
              <div key={log.id} className="px-5 py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-2 text-sm">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                    <span className="font-semibold text-[#60A5FA]">{getEventTypeLabel(log.eventType)}</span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-slate-400">Wykonano przez: {log.actor}</span>
                    {log.accountLogin && (
                      <>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="font-mono text-slate-300">{log.accountLogin}</span>
                      </>
                    )}
                  </div>
                  <p className="text-slate-200">{log.summary}</p>
                </div>
                <div className="font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                  {formatDateTimePl(log.createdAt)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
