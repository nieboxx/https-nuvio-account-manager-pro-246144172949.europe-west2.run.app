import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { Account } from '../types';
import {
  SHORT_DURATION_PRESETS,
  SUBSCRIPTION_PRESETS,
  formatDateTimePl,
  formatDaysPl,
  formatDurationPl,
} from '../lib/format';
import { api, ApiError } from '../lib/api';

interface RenewModalProps {
  account: Account;
  onClose: () => void;
  onRenewed: (message: string) => void;
}

export function RenewModal({ account, onClose, onRenewed }: RenewModalProps) {
  const [durationDays, setDurationDays] = useState(30);
  const [durationHours, setDurationHours] = useState(0);
  const [durationMinutes, setDurationMinutes] = useState(0);
  const [customMode, setCustomMode] = useState(false);
  const [customDaysInput, setCustomDaysInput] = useState('0');
  const [customHoursInput, setCustomHoursInput] = useState('2');
  const [customMinutesInput, setCustomMinutesInput] = useState('30');
  const [mode, setMode] = useState<'extend' | 'from_now'>(
    account.status === 'active' ? 'extend' : 'from_now'
  );
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const effectiveDays = customMode ? Math.max(0, Number.parseInt(customDaysInput, 10) || 0) : durationDays;
  const effectiveHours = customMode ? Math.max(0, Number.parseInt(customHoursInput, 10) || 0) : durationHours;
  const effectiveMinutes = customMode ? Math.max(0, Number.parseInt(customMinutesInput, 10) || 0) : durationMinutes;
  const totalMinutes = (effectiveDays * 24 + effectiveHours) * 60 + effectiveMinutes;
  const maxMinutes = 3650 * 24 * 60;

  const previewEnd = (() => {
    if (totalMinutes < 1 || totalMinutes > maxMinutes) return null;
    const nowMs = Date.now();
    const currentEndMs = Date.parse(account.endDate);
    const baseMs = mode === 'extend' && currentEndMs > nowMs ? currentEndMs : nowMs;
    return new Date(baseMs + totalMinutes * 60 * 1000).toISOString();
  })();

  function selectPreset(days: number, hours = 0, minutes = 0) {
    setCustomMode(false);
    setDurationDays(days);
    setDurationHours(hours);
    setDurationMinutes(minutes);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (totalMinutes < 1 || totalMinutes > maxMinutes) {
      setError('Czas przedłużenia musi wynosić od 1 minuty do 3650 dni.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.renewAccount(account.id, {
        durationDays: effectiveDays,
        durationHours: effectiveHours,
        durationMinutes: effectiveMinutes,
        mode,
      });
      onRenewed(
        `Odnowiono abonament ${res.account.login} (+${formatDurationPl(effectiveDays, effectiveHours, effectiveMinutes)}) do ${formatDateTimePl(res.account.endDate)}.`
      );
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się odnowić abonamentu.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="renew-modal-title"
    >
      <div className="w-full sm:max-w-md bg-[#0B1323] border border-[#1D2E4E] sm:rounded-xl rounded-t-2xl">
        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-[#1D2E4E]">
          <h2 id="renew-modal-title" className="text-base font-semibold text-[#E6ECF5]">
            Przedłuż abonament
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-[#E6ECF5] hover:bg-[#101A2E]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="text-sm">
            <span className="text-slate-400">Konto: </span>
            <span className="font-semibold text-[#E6ECF5]">{account.login}</span>
            <span className="text-slate-500 mx-1.5">·</span>
            <span className="font-mono text-xs text-slate-400">{account.accountId}</span>
          </div>

          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#060A12] border border-[#1D2E4E]">
            <button
              type="button"
              onClick={() => setMode('extend')}
              className={`min-h-[38px] rounded-md text-xs font-medium transition-colors ${
                mode === 'extend'
                  ? 'bg-[#15223B] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Przedłuż od obecnej daty
            </button>
            <button
              type="button"
              onClick={() => setMode('from_now')}
              className={`min-h-[38px] rounded-md text-xs font-medium transition-colors ${
                mode === 'from_now'
                  ? 'bg-[#15223B] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Ustaw od teraz
            </button>
          </div>

          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              {SUBSCRIPTION_PRESETS.map((days) => {
                const active = !customMode && durationDays === days && durationHours === 0 && durationMinutes === 0;
                return (
                  <button
                    key={days}
                    type="button"
                    onClick={() => selectPreset(days, 0, 0)}
                    className={`min-h-[40px] px-3 py-2 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                        : 'bg-[#060A12] border-[#1D2E4E] text-slate-300 hover:text-white'
                    }`}
                  >
                    +{formatDaysPl(days)}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setCustomMode(true)}
                className={`min-h-[40px] px-3 py-2 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                  customMode
                    ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                    : 'bg-[#060A12] border-[#1D2E4E] text-slate-300 hover:text-white'
                }`}
              >
                Własny
              </button>
            </div>

            <div>
              <span className="block text-[11px] text-slate-400 mb-1.5">
                Szybki wybór (minuty i godziny)
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {SHORT_DURATION_PRESETS.map((preset) => {
                  const active =
                    !customMode &&
                    durationDays === preset.days &&
                    durationHours === preset.hours &&
                    durationMinutes === preset.minutes;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => selectPreset(preset.days, preset.hours, preset.minutes)}
                      className={`min-h-[34px] px-2 py-1 rounded-lg text-[11px] font-medium border transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                          : 'bg-[#060A12] border-[#1D2E4E] text-slate-300 hover:text-white'
                      }`}
                    >
                      +{preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {customMode && (
              <div className="grid grid-cols-3 gap-2.5 pt-1">
                <div>
                  <label htmlFor="renew-custom-days" className="block text-xs text-slate-400 mb-1">
                    Dni
                  </label>
                  <input
                    id="renew-custom-days"
                    type="number"
                    min={0}
                    max={3650}
                    value={customDaysInput}
                    onChange={(e) => setCustomDaysInput(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono tabular-nums text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="renew-custom-hours" className="block text-xs text-slate-400 mb-1">
                    Godziny
                  </label>
                  <input
                    id="renew-custom-hours"
                    type="number"
                    min={0}
                    max={87600}
                    value={customHoursInput}
                    onChange={(e) => setCustomHoursInput(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono tabular-nums text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="renew-custom-minutes" className="block text-xs text-slate-400 mb-1">
                    Minuty
                  </label>
                  <input
                    id="renew-custom-minutes"
                    type="number"
                    min={0}
                    max={5256000}
                    value={customMinutesInput}
                    onChange={(e) => setCustomMinutesInput(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono tabular-nums text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="pt-2 border-t border-[#1D2E4E] flex items-center justify-between text-xs">
            <span className="text-slate-400">Nowa data zakończenia</span>
            <span className="font-mono tabular-nums text-[#93C5FD] font-medium">
              {previewEnd ? formatDateTimePl(previewEnd) : '—'}
            </span>
          </div>

          {error && (
            <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-3.5 py-2.5 text-xs text-red-200">
              {error}
            </div>
          )}

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 py-2 rounded-lg border border-[#1D2E4E] text-sm font-medium text-slate-300 hover:bg-[#101A2E]"
            >
              Anuluj
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[42px] px-5 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-sm font-semibold text-white"
            >
              {submitting ? 'Zapisywanie...' : 'Potwierdź odnowienie'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
