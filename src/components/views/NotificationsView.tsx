import { useEffect, useState } from 'react';
import { CheckCheck, Trash2 } from 'lucide-react';
import type { AppNotification } from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl } from '../../lib/format';

interface NotificationsViewProps {
  onUnreadCountChange: (count: number) => void;
}

export function NotificationsView({ onUnreadCountChange }: NotificationsViewProps) {
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function loadNotifications() {
    setLoading(true);
    setError('');
    try {
      const res = await api.getNotifications();
      setNotifications(res.notifications);
      onUnreadCountChange(res.unreadCount);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać powiadomień.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadNotifications();
  }, []);

  async function handleMarkRead(id: string) {
    try {
      const res = await api.markNotificationRead(id);
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
      onUnreadCountChange(res.unreadCount);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Operacja nie powiodła się.');
    }
  }

  async function handleReadAll() {
    try {
      await api.markAllNotificationsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      onUnreadCountChange(0);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Operacja nie powiodła się.');
    }
  }

  async function handleClearRead() {
    try {
      await api.clearReadNotifications();
      setNotifications((prev) => prev.filter((n) => !n.isRead));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Operacja nie powiodła się.');
    }
  }

  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const readCount = notifications.length - unreadCount;

  function typeLabel(type: AppNotification['type']): { text: string; color: string } {
    if (type === 'expired') return { text: 'Wygaśnięcie', color: 'text-red-400' };
    if (type === 'warning') return { text: 'Ostrzeżenie', color: 'text-amber-300' };
    if (type === 'integration') return { text: 'Integracja', color: 'text-[#60A5FA]' };
    return { text: 'Informacja', color: 'text-emerald-400' };
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
            Powiadomienia
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Alerty o automatycznym wygaśnięciu abonamentów oraz zmianach statusu kont.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={unreadCount === 0}
            onClick={() => void handleReadAll()}
            className="min-h-[38px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] bg-[#0B1323] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-1.5 disabled:opacity-50"
          >
            <CheckCheck className="w-4 h-4" />
            Oznacz wszystkie jako przeczytane
          </button>
          <button
            type="button"
            disabled={readCount === 0}
            onClick={() => void handleClearRead()}
            className="min-h-[38px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] bg-[#0B1323] hover:bg-[#101A2E] text-xs font-medium text-slate-400 hover:text-red-300 flex items-center gap-1.5 disabled:opacity-50"
          >
            <Trash2 className="w-4 h-4" />
            Usuń przeczytane
          </button>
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
              <div key={i} className="h-16 rounded-lg bg-[#101A2E] animate-pulse" />
            ))}
          </div>
        ) : notifications.length === 0 ? (
          <div className="px-6 py-14 text-center text-sm text-slate-400">
            Brak powiadomień. System utworzy alert automatycznie po wygaśnięciu abonamentu.
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {notifications.map((n) => {
              const meta = typeLabel(n.type);
              return (
                <div
                  key={n.id}
                  className={`px-5 py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 transition-colors ${
                    n.isRead ? 'bg-transparent opacity-75' : 'bg-[#101A2E]/60'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      <span className={`font-semibold ${meta.color}`}>{meta.text}</span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="font-mono text-slate-500 tabular-nums">
                        {formatDateTimePl(n.createdAt)}
                      </span>
                      {!n.isRead && (
                        <>
                          <span className="text-slate-600" aria-hidden="true">·</span>
                          <span className="text-[#60A5FA] font-medium">Nowe</span>
                        </>
                      )}
                    </div>
                    <h3 className="text-sm font-semibold text-[#E6ECF5]">{n.title}</h3>
                    <p className="text-xs text-slate-300 leading-relaxed">{n.message}</p>
                  </div>

                  {!n.isRead && (
                    <button
                      type="button"
                      onClick={() => void handleMarkRead(n.id)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:border-[#3B82F6] text-xs font-medium text-[#93C5FD] whitespace-nowrap shrink-0 self-start"
                    >
                      Oznacz przeczytane
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
