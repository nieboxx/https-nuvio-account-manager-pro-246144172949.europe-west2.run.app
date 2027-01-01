import { useEffect, useState } from 'react';
import { Ban, CalendarPlus, Check, CheckCircle2, Copy, Film, KeyRound, MonitorSmartphone, Pencil, RefreshCw, Trash2, X } from 'lucide-react';
import type { Account, ActiveDeviceItem, AuditLog, SubscriptionHistoryItem, WatchHistoryItem } from '../types';
import { api, ApiError } from '../lib/api';
import {
  formatDateTimePl,
  formatDaysPl,
  getEventTypeLabel,
  getIntegrationLabel,
} from '../lib/format';
import { Countdown } from './Countdown';
import { StatusText } from './StatusText';

interface AccountDetailModalProps {
  accountId: string;
  nowMs: number;
  onClose: () => void;
  onEdit: (account: Account) => void;
  onRenew: (account: Account) => void;
  onDeleteRequest: (account: Account) => void;
  onStatusUpdated: (message: string) => void;
  onRefreshTrigger: () => void;
}

export function AccountDetailModal({
  accountId,
  nowMs,
  onClose,
  onEdit,
  onRenew,
  onDeleteRequest,
  onStatusUpdated,
  onRefreshTrigger,
}: AccountDetailModalProps) {
  const [account, setAccount] = useState<Account | null>(null);
  const [history, setHistory] = useState<SubscriptionHistoryItem[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [watchHistory, setWatchHistory] = useState<WatchHistoryItem[]>([]);
  const [watchMeta, setWatchMeta] = useState<{ retentionDays: number; maxPerAccount: number }>({
    retentionDays: 30,
    maxPerAccount: 50,
  });
  const [activeDevices, setActiveDevices] = useState<ActiveDeviceItem[]>([]);
  const [activeDeviceMeta, setActiveDeviceMeta] = useState<{ windowMinutes: number; maxDevices: number }>({
    windowMinutes: 30,
    maxDevices: 0,
  });
  const [clearingWatch, setClearingWatch] = useState(false);
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [rotatedPassword, setRotatedPassword] = useState<string | null>(null);
  const [copiedPassword, setCopiedPassword] = useState(false);

  async function loadDetail() {
    setLoading(true);
    setError('');
    try {
      const [res, watchRes, devicesRes] = await Promise.all([
        api.getAccountDetail(accountId),
        api.getAccountWatchHistory(accountId).catch(() => ({
          items: [] as WatchHistoryItem[],
          retentionDays: 30,
          maxPerAccount: 50,
          serverTime: '',
        })),
        api.getAccountActiveDevices(accountId).catch(() => ({
          windowMinutes: 30,
          maxDevices: 0,
          devices: [] as ActiveDeviceItem[],
          serverTime: '',
        })),
      ]);
      setAccount(res.account);
      setHistory(res.subscriptionHistory);
      setLogs(res.auditLogs);
      setWatchHistory(watchRes.items);
      setWatchMeta({
        retentionDays: watchRes.retentionDays,
        maxPerAccount: watchRes.maxPerAccount,
      });
      setActiveDevices(devicesRes.devices);
      setActiveDeviceMeta({
        windowMinutes: devicesRes.windowMinutes,
        maxDevices: devicesRes.maxDevices,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać szczegółów konta.');
    } finally {
      setLoading(false);
    }
  }

  async function handleClearWatchHistory() {
    if (!account) return;
    setClearingWatch(true);
    setError('');
    try {
      const res = await api.clearAccountWatchHistory(account.id);
      setWatchHistory([]);
      onStatusUpdated(
        res.deletedCount > 0
          ? `Wyczyszczono historię oglądania (${res.deletedCount}).`
          : 'Historia oglądania była już pusta.',
      );
      void loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się wyczyścić historii oglądania.');
    } finally {
      setClearingWatch(false);
    }
  }

  function formatEpisodeCode(season: number | null, episode: number | null): string | null {
    if (season == null || episode == null) return null;
    const s = String(season).padStart(2, '0');
    const e = String(episode).padStart(2, '0');
    return `S${s}E${e}`;
  }

  useEffect(() => {
    void loadDetail();
  }, [accountId]);

  async function handleToggleStatus(target: 'active' | 'suspended') {
    if (!account) return;
    setActionBusy(true);
    setError('');
    setInfoMsg('');
    try {
      const res = await api.changeAccountStatus(account.id, {
        status: target,
        reason: target === 'suspended' ? 'Ręczna blokada przez administratora' : 'Ręczne odblokowanie',
      });
      setAccount(res.account);
      onStatusUpdated(
        target === 'suspended'
          ? `Zablokowano konto ${res.account.login}.`
          : `Aktywowano konto ${res.account.login}.`
      );
      setInfoMsg(res.integrationMessage);
      onRefreshTrigger();
      void loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Operacja nie powiodła się.');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleSync() {
    if (!account) return;
    setActionBusy(true);
    setError('');
    setInfoMsg('');
    try {
      const res = await api.syncNuvioAccount(account.id);
      setInfoMsg(res.message);
      void loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się uruchomić synchronizacji.');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleRotatePassword() {
    if (!account) return;
    setActionBusy(true);
    setError('');
    setInfoMsg('');
    setRotatedPassword(null);
    setCopiedPassword(false);
    try {
      const res = await api.rotateAccountPassword(account.id);
      setAccount(res.account);
      setRotatedPassword(res.newPassword);
      setInfoMsg(res.integrationMessage);
      onStatusUpdated(
        res.remoteExecuted
          ? `Zmieniono hasło i wylogowano sesje konta ${res.account.login}.`
          : `Zrotowano lokalne hasło konta ${res.account.login}.`
      );
      onRefreshTrigger();
      void loadDetail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się zrotować hasła.');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleCopyRotatedPassword() {
    if (!rotatedPassword) return;
    try {
      await navigator.clipboard.writeText(rotatedPassword);
      setCopiedPassword(true);
      setTimeout(() => setCopiedPassword(false), 2000);
    } catch {
      setError('Nie udało się skopiować hasła do schowka. Zaznacz je ręcznie.');
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="detail-modal-title"
    >
      <div className="w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto bg-[#0B1323] border border-[#1D2E4E] sm:rounded-xl rounded-t-2xl">
        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-[#1D2E4E] sticky top-0 bg-[#0B1323] z-10">
          <div className="min-w-0">
            <h2 id="detail-modal-title" className="text-base font-semibold text-[#E6ECF5] truncate">
              {account ? account.login : 'Szczegóły konta'}
            </h2>
            {account && (
              <div className="text-xs text-slate-400 font-mono mt-0.5 flex items-center gap-2">
                <span>{account.accountId}</span>
                <span aria-hidden="true">·</span>
                <StatusText status={account.status} isExpiringSoon={account.isExpiringSoon} />
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-[#E6ECF5] hover:bg-[#101A2E] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {loading ? (
            <div className="py-12 text-center text-sm text-slate-400">Ładowanie danych konta...</div>
          ) : error && !account ? (
            <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200">
              {error}
            </div>
          ) : account ? (
            <>
              <div>
                <div className="text-xs font-medium text-slate-400 mb-2">Pozostały czas abonamentu</div>
                <Countdown
                  endDate={account.endDate}
                  status={account.status}
                  nowMs={nowMs}
                  variant="expanded"
                  onExpire={onRefreshTrigger}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 py-4 border-y border-[#1D2E4E] text-sm">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Początek</span>
                  <span className="font-mono text-xs text-[#E6ECF5] tabular-nums">
                    {formatDateTimePl(account.startDate)}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Zakończenie</span>
                  <span className="font-mono text-xs text-[#E6ECF5] tabular-nums">
                    {formatDateTimePl(account.endDate)}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Okres</span>
                  <span className="text-[#E6ECF5] tabular-nums">{formatDaysPl(account.durationDays)}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Integracja Nuvio TV</span>
                  <span className="text-xs text-slate-200">{getIntegrationLabel(account.integrationStatus)}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Hasło użytkownika</span>
                  <span className="text-xs text-slate-200">
                    {account.hasPassword ? 'Ustawione (skrót scrypt)' : 'Nie ustawiono'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Utworzono</span>
                  <span className="font-mono text-xs text-slate-300 tabular-nums">
                    {formatDateTimePl(account.createdAt)}
                  </span>
                </div>
                {account.notes && (
                  <div className="sm:col-span-2 pt-2">
                    <div className="text-xs text-slate-400 mb-1">Notatka</div>
                    <div className="text-sm text-slate-200">{account.notes}</div>
                  </div>
                )}
              </div>

              {error && (
                <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-3.5 py-2.5 text-xs text-red-200">
                  {error}
                </div>
              )}

              {rotatedPassword && (
                <div className="rounded-lg bg-[#060A12] border border-[#2563EB] p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#93C5FD]">
                      Nowe hasło (wyświetlane jednorazowo)
                    </span>
                    <button
                      type="button"
                      onClick={() => setRotatedPassword(null)}
                      className="text-[11px] text-slate-400 hover:text-slate-200"
                    >
                      Ukryj
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 px-3 py-2 rounded bg-[#0B1323] border border-[#1D2E4E] text-sm font-mono text-[#E6ECF5] select-all break-all">
                      {rotatedPassword}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyRotatedPassword()}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      {copiedPassword ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedPassword ? 'Skopiowano' : 'Kopiuj'}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Zapisz hasło teraz — w bazie danych przechowywany jest wyłącznie skrót scrypt i nie będzie można go ponownie odczytać.
                  </p>
                </div>
              )}

              {infoMsg && (
                <div className="rounded-lg bg-[#101A2E] border border-[#1D2E4E] px-3.5 py-2.5 text-xs text-slate-300 leading-relaxed">
                  {infoMsg}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onRenew(account)}
                  className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <CalendarPlus className="w-3.5 h-3.5" />
                  Przedłuż
                </button>
                <button
                  type="button"
                  onClick={() => onEdit(account)}
                  className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  Edytuj
                </button>
                {account.status === 'active' ? (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleToggleStatus('suspended')}
                    className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-amber-300 flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-60"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    Zablokuj
                  </button>
                ) : (
                  account.status === 'suspended' && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleToggleStatus('active')}
                      className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-emerald-400 flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-60"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Odblokuj
                    </button>
                  )
                )}
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleRotatePassword()}
                  className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-medium text-[#93C5FD] flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-60"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  Zrotuj hasło i wyloguj
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleSync()}
                  className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-60"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Sprawdź adapter Nuvio
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteRequest(account)}
                  className="min-h-[40px] px-3.5 py-2 rounded-lg border border-red-900/60 hover:bg-red-950/50 text-xs font-medium text-red-400 flex items-center gap-1.5 transition-colors whitespace-nowrap sm:ml-auto"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Usuń
                </button>
              </div>

              <div className="pt-2">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <h3 className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                    <MonitorSmartphone className="w-3.5 h-3.5 text-emerald-400" />
                    Aktywne urządzenia i IP ({activeDevices.length}
                    {activeDeviceMeta.maxDevices > 0 ? ` / ${activeDeviceMeta.maxDevices}` : ''})
                  </h3>
                  <span className="text-[11px] text-slate-500">
                    ostatnie {activeDeviceMeta.windowMinutes} min
                  </span>
                </div>
                {activeDevices.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Brak aktywnych połączeń w ostatnich {activeDeviceMeta.windowMinutes} minutach.
                  </p>
                ) : (
                  <div className="divide-y divide-[#1D2E4E] border-y border-[#1D2E4E]">
                    {activeDevices.map((dev) => (
                      <div
                        key={dev.deviceHash}
                        className="py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="font-mono font-semibold text-[#93C5FD]">
                              {dev.ip || 'IP niedostępne'}
                            </span>
                            <span className="text-slate-600" aria-hidden="true">·</span>
                            <span className="text-slate-300 truncate max-w-[260px]">
                              {dev.userAgentShort}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {dev.addonKinds.join(', ')} · zapytań: {dev.requestCount}
                          </div>
                        </div>
                        <div className="font-mono text-slate-400 tabular-nums shrink-0">
                          {formatDateTimePl(dev.lastSeenAt)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-2">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <h3 className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                    <Film className="w-3.5 h-3.5 text-[#60A5FA]" />
                    Ostatnio oglądane ({watchHistory.length})
                  </h3>
                  {watchHistory.length > 0 && (
                    <button
                      type="button"
                      disabled={clearingWatch}
                      onClick={() => void handleClearWatchHistory()}
                      className="text-[11px] font-medium text-red-400 hover:text-red-300 disabled:opacity-50"
                    >
                      {clearingWatch ? 'Czyszczenie...' : 'Wyczyść historię'}
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 mb-3">
                  Uruchomienia przez link dodatku (bez minuty pauzy). Limit: {watchMeta.maxPerAccount} pozycji / {watchMeta.retentionDays} dni.
                </p>
                {watchHistory.length === 0 ? (
                  <p className="text-xs text-slate-500">Brak zapisanych odtworzeń dla tego konta.</p>
                ) : (
                  <div className="divide-y divide-[#1D2E4E] border-y border-[#1D2E4E] max-h-60 overflow-y-auto">
                    {watchHistory.map((item) => {
                      const epCode = formatEpisodeCode(item.season, item.episode);
                      return (
                        <div
                          key={item.id}
                          className="py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              <span className="text-[#E6ECF5] font-medium truncate max-w-[300px]">
                                {item.title}
                              </span>
                              {epCode && (
                                <span className="font-mono text-[#93C5FD]">{epCode}</span>
                              )}
                              <span className="text-slate-600" aria-hidden="true">·</span>
                              <span className={item.sourceKind === 'webdav' ? 'text-emerald-400' : 'text-[#60A5FA]'}>
                                {item.sourceKind === 'webdav' ? 'WebDAV' : 'AIO & Stream'}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {item.clientIp ? (
                                <>
                                  <span className="font-mono text-slate-400">{item.clientIp}</span>
                                  <span className="mx-1.5 text-slate-600">·</span>
                                </>
                              ) : null}
                              {item.deviceLabel}
                            </div>
                          </div>
                          <div className="font-mono text-slate-400 tabular-nums shrink-0">
                            {formatDateTimePl(item.watchedAt)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="pt-2">
                <h3 className="text-xs font-semibold text-slate-300 mb-3">Historia abonamentu</h3>
                {history.length === 0 ? (
                  <p className="text-xs text-slate-500">Brak zapisanych zmian abonamentu.</p>
                ) : (
                  <div className="divide-y divide-[#1D2E4E] border-y border-[#1D2E4E]">
                    {history.map((item) => (
                      <div key={item.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs">
                        <div>
                          <span className="text-[#E6ECF5] font-medium">{item.action}</span>
                          <span className="text-slate-500 mx-1.5">·</span>
                          <span className="text-slate-400">{item.performedBy}</span>
                        </div>
                        <div className="font-mono text-slate-400 tabular-nums">
                          {formatDateTimePl(item.createdAt)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-300 mb-3">Ostatnie zdarzenia</h3>
                {logs.length === 0 ? (
                  <p className="text-xs text-slate-500">Brak zdarzeń dla tego konta.</p>
                ) : (
                  <div className="divide-y divide-[#1D2E4E] border-y border-[#1D2E4E]">
                    {logs.slice(0, 8).map((log) => (
                      <div key={log.id} className="py-2.5 text-xs space-y-0.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-[#93C5FD]">{getEventTypeLabel(log.eventType)}</span>
                          <span className="font-mono text-slate-500 tabular-nums">{formatDateTimePl(log.createdAt)}</span>
                        </div>
                        <p className="text-slate-300">{log.summary}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
