import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BellRing,
  Download,
  Eye,
  EyeOff,
  RefreshCw,
  Save,
  Send,
  Star,
  Upload,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl } from '../../lib/format';

interface ToolsViewProps {
  onToast: (message: string, tone?: 'info' | 'error') => void;
}

type GroupScope = 'iptv' | 'vod_movie' | 'vod_series';

const ADDON_KIND_LABELS: Record<string, string> = {
  iptv: 'IPTV',
  vod: 'VOD',
  tmdb: 'TMDB PL',
  torbox: 'TorBox PL',
  subtitles: 'Napisy PL',
  trakt: 'Trakt',
  xtream: 'Xtream',
  account: 'Status',
};

export function ToolsView({ onToast }: ToolsViewProps) {
  const [loading, setLoading] = useState(true);
  const [daysBeforeExpiry, setDaysBeforeExpiry] = useState(3);
  const [notifyTelegram, setNotifyTelegram] = useState(false);
  const [notifyDiscord, setNotifyDiscord] = useState(false);
  const [notifyEmail, setNotifyEmail] = useState(false);
  const [alertOnEpgError, setAlertOnEpgError] = useState(true);
  const [alertOnTorboxExpiry, setAlertOnTorboxExpiry] = useState(true);
  const [channels, setChannels] = useState({
    telegramConfigured: false,
    discordConfigured: false,
    emailConfigured: false,
  });
  const [savingAlerts, setSavingAlerts] = useState(false);
  const [testingAlerts, setTestingAlerts] = useState(false);
  const [sweepingAlerts, setSweepingAlerts] = useState(false);
  const [lastSweepSummary, setLastSweepSummary] = useState<string | null>(null);

  const [usageAccounts, setUsageAccounts] = useState<
    Array<{ id: string; login: string; accountId: string; status: string; activeDevices: number; maxDevices: number }>
  >([]);
  const [requestsByAddon, setRequestsByAddon] = useState<Array<{ addonKind: string; count: number }>>([]);
  const [recentSessions, setRecentSessions] = useState<
    Array<{
      id: string;
      accountLogin: string;
      tokenPrefix: string;
      addonKind: string;
      userAgentShort: string;
      requestCount: number;
      lastSeenAt: string;
    }>
  >([]);
  const [limitDrafts, setLimitDrafts] = useState<Record<string, string>>({});
  const [savingLimitId, setSavingLimitId] = useState<string | null>(null);

  const [groupScope, setGroupScope] = useState<GroupScope>('iptv');
  const [groups, setGroups] = useState<Array<{ groupName: string; count: number; isHidden: boolean; sortOrder: number }>>([]);
  const [savingGroups, setSavingGroups] = useState(false);
  const [favorites, setFavorites] = useState<Array<{ channelId: string; name: string; groupTitle: string }>>([]);

  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [alertRes, usageRes, favRes] = await Promise.all([
        api.getAlertSettings(),
        api.getUsageSummary(),
        api.getIptvFavorites(),
      ]);
      setDaysBeforeExpiry(alertRes.settings.daysBeforeExpiry);
      setNotifyTelegram(alertRes.settings.notifyTelegram);
      setNotifyDiscord(alertRes.settings.notifyDiscord);
      setNotifyEmail(alertRes.settings.notifyEmail);
      setAlertOnEpgError(alertRes.settings.alertOnEpgError);
      setAlertOnTorboxExpiry(alertRes.settings.alertOnTorboxExpiry);
      setChannels(alertRes.channels);
      setUsageAccounts(usageRes.accounts);
      setRequestsByAddon(usageRes.requestsByAddon);
      setRecentSessions(usageRes.recentSessions);
      setLimitDrafts(Object.fromEntries(usageRes.accounts.map((a) => [a.id, String(a.maxDevices)])));
      setFavorites(favRes.favorites);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się wczytać ustawień narzędzi.', 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  const loadGroups = useCallback(async (scope: GroupScope) => {
    try {
      const res = await api.getGroupPrefs(scope);
      setGroups(res.groups);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się pobrać listy kategorii.', 'error');
    }
  }, [onToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    void loadGroups(groupScope);
  }, [groupScope, loadGroups]);

  async function handleSaveAlerts() {
    setSavingAlerts(true);
    try {
      await api.saveAlertSettings({
        daysBeforeExpiry,
        notifyTelegram,
        notifyDiscord,
        notifyEmail,
        alertOnEpgError,
        alertOnTorboxExpiry,
      });
      onToast('Zapisano ustawienia alertów.', 'info');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zapisać alertów.', 'error');
    } finally {
      setSavingAlerts(false);
    }
  }

  async function handleTestAlerts() {
    setTestingAlerts(true);
    try {
      const res = await api.testAlerts();
      const okCount = res.sent.filter((s) => s.ok).length;
      const fail = res.sent.find((s) => !s.ok);
      if (fail) {
        onToast(`Błąd (${fail.channel}): ${fail.error || 'nie wysłano'}.`, 'error');
      } else {
        onToast(`Wysłano test na ${okCount} ${okCount === 1 ? 'kanał' : 'kanały'}.`, 'info');
      }
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się wysłać testu.', 'error');
    } finally {
      setTestingAlerts(false);
    }
  }

  async function handleRunSweep() {
    setSweepingAlerts(true);
    try {
      const res = await api.runAlertSweep();
      setLastSweepSummary(res.summary);
      onToast(res.triggered ? 'Sprawdzono i wysłano alerty.' : 'Wszystko w normie — brak alertów.', 'info');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Błąd sprawdzania alertów.', 'error');
    } finally {
      setSweepingAlerts(false);
    }
  }

  async function handleSaveLimit(accountId: string) {
    setSavingLimitId(accountId);
    try {
      const num = Math.max(0, Math.min(50, Math.round(Number(limitDrafts[accountId] || 0))));
      await api.saveAccountDeviceLimit(accountId, num);
      setUsageAccounts((prev) => prev.map((a) => (a.id === accountId ? { ...a, maxDevices: num } : a)));
      onToast(num === 0 ? 'Ustawiono brak limitu urządzeń.' : `Ustawiono limit: ${num} urządzeń.`, 'info');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zapisać limitu.', 'error');
    } finally {
      setSavingLimitId(null);
    }
  }

  function moveGroup(idx: number, dir: -1 | 1) {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= groups.length) return;
    setGroups((prev) => {
      const copy = [...prev];
      const temp = copy[idx]!;
      copy[idx] = copy[nextIdx]!;
      copy[nextIdx] = temp;
      return copy;
    });
  }

  function toggleGroupHidden(idx: number) {
    setGroups((prev) => prev.map((g, i) => (i === idx ? { ...g, isHidden: !g.isHidden } : g)));
  }

  async function handleSaveGroups() {
    setSavingGroups(true);
    try {
      await api.saveGroupPrefs(
        groupScope,
        groups.map((g) => ({ groupName: g.groupName, isHidden: g.isHidden })),
      );
      onToast('Zapisano kolejność i widoczność kategorii w Nuvio TV.', 'info');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zapisać kategorii.', 'error');
    } finally {
      setSavingGroups(false);
    }
  }

  async function handleRemoveFavorite(channelId: string) {
    try {
      await api.toggleIptvFavorite(channelId);
      setFavorites((prev) => prev.filter((f) => f.channelId !== channelId));
      onToast('Usunięto kanał z ulubionych.', 'info');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zaktualizować ulubionych.', 'error');
    }
  }

  async function handleExportBackup() {
    setExporting(true);
    try {
      await api.downloadBackupJson();
      onToast('Pobrano kopię zapasową konfiguracji (JSON).', 'info');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Eksport kopii nie powiódł się.', 'error');
    } finally {
      setExporting(false);
    }
  }

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const res = await api.importBackupJson(parsed);
      onToast(
        `Przywrócono: listy TMDB (${res.restored.tmdbLists}), kategorie (${res.restored.groupPrefs})${res.restored.alerts ? ', alerty' : ''}.`,
        'info',
      );
      await loadAll();
      await loadGroups(groupScope);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nieprawidłowy plik kopii zapasowej.', 'error');
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#E6ECF5] tracking-tight">
            Alerty, Limity i Kopia
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Powiadomienia Telegram/Discord/e-mail, limity jednoczesnych urządzeń, ukrywanie kategorii IPTV/VOD oraz kopie zapasowe.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadAll()}
          className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 self-start sm:self-auto"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Odśwież
        </button>
      </div>

      {/* 1. Alerts */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
        <div className="flex items-center gap-2">
          <BellRing className="w-4 h-4 text-[#60A5FA]" />
          <h2 className="text-sm font-semibold text-[#E6ECF5]">Alerty (Telegram / Discord / E-mail)</h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <label className="flex items-center justify-between gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] px-3.5 py-3">
            <span>
              <span className="block font-medium text-[#E6ECF5]">Telegram</span>
              <span className={channels.telegramConfigured ? 'text-emerald-400' : 'text-slate-500'}>
                {channels.telegramConfigured ? 'Skonfigurowano' : 'Brak TELEGRAM_BOT_TOKEN'}
              </span>
            </span>
            <input type="checkbox" checked={notifyTelegram} onChange={(e) => setNotifyTelegram(e.target.checked)} className="rounded border-[#1D2E4E]" />
          </label>
          <label className="flex items-center justify-between gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] px-3.5 py-3">
            <span>
              <span className="block font-medium text-[#E6ECF5]">Discord Webhook</span>
              <span className={channels.discordConfigured ? 'text-emerald-400' : 'text-slate-500'}>
                {channels.discordConfigured ? 'Skonfigurowano' : 'Brak DISCORD_WEBHOOK_URL'}
              </span>
            </span>
            <input type="checkbox" checked={notifyDiscord} onChange={(e) => setNotifyDiscord(e.target.checked)} className="rounded border-[#1D2E4E]" />
          </label>
          <label className="flex items-center justify-between gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] px-3.5 py-3">
            <span>
              <span className="block font-medium text-[#E6ECF5]">E-mail (Resend)</span>
              <span className={channels.emailConfigured ? 'text-emerald-400' : 'text-slate-500'}>
                {channels.emailConfigured ? 'Skonfigurowano' : 'Brak RESEND_API_KEY'}
              </span>
            </span>
            <input type="checkbox" checked={notifyEmail} onChange={(e) => setNotifyEmail(e.target.checked)} className="rounded border-[#1D2E4E]" />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
          <label className="inline-flex items-center gap-2">
            <span>Ostrzegaj</span>
            <input
              type="number"
              min={1}
              max={30}
              value={daysBeforeExpiry}
              onChange={(e) => setDaysBeforeExpiry(Math.max(1, Math.min(30, Number(e.target.value) || 3)))}
              className="w-16 min-h-[34px] px-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-center font-mono text-[#E6ECF5]"
            />
            <span>dni przed wygaśnięciem</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={alertOnEpgError} onChange={(e) => setAlertOnEpgError(e.target.checked)} className="rounded border-[#1D2E4E]" />
            Alert o błędzie IPTV / EPG
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={alertOnTorboxExpiry} onChange={(e) => setAlertOnTorboxExpiry(e.target.checked)} className="rounded border-[#1D2E4E]" />
            Alert o wygasającym TorBox
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={savingAlerts}
            onClick={() => void handleSaveAlerts()}
            className="min-h-[36px] px-4 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <Save className="w-3.5 h-3.5" />
            {savingAlerts ? 'Zapisywanie...' : 'Zapisz alerty'}
          </button>
          <button
            type="button"
            disabled={sweepingAlerts}
            onClick={() => void handleRunSweep()}
            className="min-h-[36px] px-3.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5"
          >
            <Activity className="w-3.5 h-3.5" />
            Sprawdź teraz
          </button>
          <button
            type="button"
            disabled={testingAlerts}
            onClick={() => void handleTestAlerts()}
            className="min-h-[36px] px-3.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5"
          >
            <Send className="w-3.5 h-3.5" />
            Wyślij test
          </button>
        </div>

        {lastSweepSummary && (
          <pre className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3 text-xs text-slate-300 whitespace-pre-wrap">
            {lastSweepSummary}
          </pre>
        )}
      </section>

      {/* 2. Usage Stats & Device Limits */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E]">
          <h2 className="text-sm font-semibold text-[#E6ECF5] flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#60A5FA]" />
            Statystyki użycia i limity urządzeń
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Ustaw maksymalną liczbę jednoczesnych urządzeń (0 = bez limitu). Identyfikatory urządzeń są przechowywane wyłącznie jako anonimowy hash SHA-256.
          </p>
        </div>

        {requestsByAddon.length > 0 && (
          <div className="px-5 py-3 border-b border-[#1D2E4E] flex flex-wrap gap-4 text-xs bg-[#080F1D]">
            {requestsByAddon.map((r) => (
              <div key={r.addonKind} className="text-slate-400">
                {ADDON_KIND_LABELS[r.addonKind] || r.addonKind}:{' '}
                <span className="font-mono font-semibold text-[#E6ECF5]">{r.count}</span>
              </div>
            ))}
          </div>
        )}

        <div className="divide-y divide-[#1D2E4E]">
          {usageAccounts.map((acc) => (
            <div key={acc.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div className="min-w-0">
                <div className="font-semibold text-[#E6ECF5] truncate">{acc.login}</div>
                <div className="text-[11px] text-slate-400">
                  Aktywne urządzenia (30 min): <span className="font-mono text-[#93C5FD]">{acc.activeDevices}</span>
                  {' · '}Limit: <span className="font-mono">{acc.maxDevices === 0 ? 'bez limitu' : acc.maxDevices}</span>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <input
                  type="number"
                  min={0}
                  max={50}
                  aria-label={`Limit urządzeń dla ${acc.login}`}
                  value={limitDrafts[acc.id] ?? '0'}
                  onChange={(e) => setLimitDrafts((prev) => ({ ...prev, [acc.id]: e.target.value }))}
                  className="w-20 min-h-[34px] px-2.5 rounded-lg bg-[#060A12] border border-[#1D2E4E] font-mono text-xs text-[#E6ECF5]"
                />
                <button
                  type="button"
                  disabled={savingLimitId === acc.id}
                  onClick={() => void handleSaveLimit(acc.id)}
                  className="min-h-[34px] px-3 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200"
                >
                  Zapisz
                </button>
              </div>
            </div>
          ))}
        </div>

        {recentSessions.length > 0 && (
          <div className="border-t border-[#1D2E4E] px-5 py-3 space-y-2 bg-[#080F1D]">
            <div className="text-[11px] font-semibold text-slate-400">Ostatnia aktywność dodatków</div>
            <div className="divide-y divide-[#1D2E4E]/70 text-[11px]">
              {recentSessions.slice(0, 8).map((s) => (
                <div key={s.id} className="py-1.5 flex flex-wrap items-center justify-between gap-2 text-slate-400">
                  <span>
                    <span className="text-[#E6ECF5] font-medium">{s.accountLogin}</span> · {ADDON_KIND_LABELS[s.addonKind] || s.addonKind} · {s.userAgentShort}
                  </span>
                  <span className="font-mono">{s.requestCount} żądań · {formatDateTimePl(s.lastSeenAt)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 3. Categories hide/reorder & IPTV Favorites */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5]">Kategorie i ulubione IPTV / VOD</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Ukryj niechciane grupy i ustaw kolejność katalogów widocznych w Nuvio TV.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={groupScope}
              onChange={(e) => setGroupScope(e.target.value as GroupScope)}
              aria-label="Zakres kategorii"
              className="min-h-[34px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5]"
            >
              <option value="iptv">Kanały IPTV</option>
              <option value="vod_movie">Filmy VOD</option>
              <option value="vod_series">Seriale VOD</option>
            </select>
            <button
              type="button"
              disabled={savingGroups || groups.length === 0}
              onClick={() => void handleSaveGroups()}
              className="min-h-[34px] px-3.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {savingGroups ? 'Zapisywanie...' : 'Zapisz kolejność'}
            </button>
          </div>
        </div>

        {groups.length === 0 ? (
          <div className="px-5 py-6 text-xs text-slate-500">Brak kategorii w wybranym zakresie.</div>
        ) : (
          <div className="divide-y divide-[#1D2E4E] max-h-80 overflow-y-auto">
            {groups.map((g, idx) => (
              <div key={g.groupName} className="px-5 py-2.5 flex items-center justify-between gap-3 text-xs">
                <div className={`min-w-0 truncate ${g.isHidden ? 'text-slate-500 line-through' : 'text-[#E6ECF5]'}`}>
                  <span className="font-medium">{g.groupName}</span>
                  <span className="ml-2 text-[11px] font-mono text-slate-500">({g.count})</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button type="button" onClick={() => moveGroup(idx, -1)} disabled={idx === 0} aria-label="W górę" className="w-7 h-7 rounded border border-[#1D2E4E] flex items-center justify-center text-slate-300 hover:bg-[#101A2E] disabled:opacity-30">
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button type="button" onClick={() => moveGroup(idx, 1)} disabled={idx === groups.length - 1} aria-label="W dół" className="w-7 h-7 rounded border border-[#1D2E4E] flex items-center justify-center text-slate-300 hover:bg-[#101A2E] disabled:opacity-30">
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button type="button" onClick={() => toggleGroupHidden(idx)} className="min-h-[28px] px-2.5 rounded border border-[#1D2E4E] text-[11px] text-slate-300 hover:bg-[#101A2E] inline-flex items-center gap-1">
                    {g.isHidden ? <Eye className="w-3 h-3 text-emerald-400" /> : <EyeOff className="w-3 h-3" />}
                    {g.isHidden ? 'Pokaż' : 'Ukryj'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="border-t border-[#1D2E4E] px-5 py-4 space-y-2 bg-[#080F1D]">
          <div className="text-xs font-semibold text-[#E6ECF5] flex items-center gap-1.5">
            <Star className="w-3.5 h-3.5 text-amber-300" />
            Ulubione kanały IPTV ({favorites.length})
          </div>
          {favorites.length === 0 ? (
            <p className="text-[11px] text-slate-500">
              Brak ulubionych kanałów — dodaj je klikając gwiazdkę przy kanale w zakładce Telewizja IPTV, a w Nuvio TV pojawi się osobny katalog „★ Ulubione kanały”.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {favorites.map((fav) => (
                <button
                  key={fav.channelId}
                  type="button"
                  onClick={() => void handleRemoveFavorite(fav.channelId)}
                  className="px-2.5 py-1 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-[11px] text-slate-200 hover:border-red-800 hover:text-red-200"
                  title="Kliknij, aby usunąć z ulubionych"
                >
                  ★ {fav.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 4. Backup Export / Import */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-3">
        <h2 className="text-sm font-semibold text-[#E6ECF5]">Kopia zapasowa konfiguracji</h2>
        <p className="text-xs text-slate-400">
          Eksport pobiera plik JSON z ustawieniami, listami IPTV/VOD, własnymi listami TMDB, kategoriami, ulubionymi i alertami (bez haseł i kluczy API). Import bezpiecznie przywraca własne listy TMDB, kategorie i ustawienia alertów.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportBackup()}
            className="min-h-[38px] px-4 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <Download className="w-4 h-4" />
            {exporting ? 'Eksportowanie...' : 'Pobierz kopię (JSON)'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />
          <button
            type="button"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[38px] px-4 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <Upload className="w-4 h-4" />
            {importing ? 'Importowanie...' : 'Przywróć z pliku JSON'}
          </button>
        </div>
      </section>
    </div>
  );
}
