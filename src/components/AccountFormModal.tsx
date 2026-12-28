import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { Account } from '../types';
import {
  SHORT_DURATION_PRESETS,
  SUBSCRIPTION_PRESETS,
  formatDateTimePl,
  formatDaysPl,
  formatDurationPl,
  toDateTimeLocalInput,
} from '../lib/format';
import { api, ApiError } from '../lib/api';

interface AccountFormModalProps {
  mode: 'create' | 'edit';
  account?: Account | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function AccountFormModal({ mode, account, onClose, onSaved }: AccountFormModalProps) {
  const isEdit = mode === 'edit' && Boolean(account);

  const [login, setLogin] = useState(account?.login || '');
  const [accountId, setAccountId] = useState(account?.accountId || '');
  const [password, setPassword] = useState('');
  const [startDate, setStartDate] = useState(
    toDateTimeLocalInput(account?.startDate)
  );
  const [endDate, setEndDate] = useState(
    account?.endDate ? toDateTimeLocalInput(account.endDate) : ''
  );
  const [durationDays, setDurationDays] = useState<number>(account?.durationDays || 30);
  const [durationHours, setDurationHours] = useState<number>(0);
  const [durationMinutes, setDurationMinutes] = useState<number>(0);
  const [customDaysMode, setCustomDaysMode] = useState<boolean>(
    Boolean(account && !(SUBSCRIPTION_PRESETS as readonly number[]).includes(account.durationDays))
  );
  const [customDaysInput, setCustomDaysInput] = useState<string>(String(account?.durationDays || 30));
  const [customHoursInput, setCustomHoursInput] = useState<string>('0');
  const [customMinutesInput, setCustomMinutesInput] = useState<string>('0');
  const [notes, setNotes] = useState(account?.notes || '');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const effectiveDays = customDaysMode ? Math.max(0, Number.parseInt(customDaysInput, 10) || 0) : durationDays;
  const effectiveHours = customDaysMode ? Math.max(0, Number.parseInt(customHoursInput, 10) || 0) : durationHours;
  const effectiveMinutes = customDaysMode ? Math.max(0, Number.parseInt(customMinutesInput, 10) || 0) : durationMinutes;
  const totalMinutes = (effectiveDays * 24 + effectiveHours) * 60 + effectiveMinutes;
  const maxMinutes = 3650 * 24 * 60;

  const computedEndIso = (() => {
    if (isEdit && endDate) {
      const parsed = Date.parse(endDate);
      return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
    }
    const startMs = startDate ? Date.parse(startDate) : Date.now();
    if (Number.isNaN(startMs) || totalMinutes < 1 || totalMinutes > maxMinutes) return null;
    return new Date(startMs + totalMinutes * 60 * 1000).toISOString();
  })();

  function selectPreset(days: number, hours = 0, minutes = 0) {
    setCustomDaysMode(false);
    setDurationDays(days);
    setDurationHours(hours);
    setDurationMinutes(minutes);
    setCustomDaysInput(String(days));
    setCustomHoursInput(String(hours));
    setCustomMinutesInput(String(minutes));
  }

  function bumpEditEndDate(addMinutes: number) {
    const baseMs = endDate && !Number.isNaN(Date.parse(endDate)) ? Date.parse(endDate) : Date.now();
    setEndDate(toDateTimeLocalInput(new Date(baseMs + addMinutes * 60 * 1000).toISOString()));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError('');

    if (!isEdit && (totalMinutes < 1 || totalMinutes > maxMinutes)) {
      setError('Czas abonamentu musi wynosić od 1 minuty do 3650 dni.');
      return;
    }

    setSubmitting(true);
    try {
      if (isEdit && account) {
        const startIso = startDate ? new Date(startDate).toISOString() : undefined;
        const endIso = endDate ? new Date(endDate).toISOString() : undefined;
        await api.updateAccount(account.id, {
          login: login.trim(),
          accountId: accountId.trim(),
          newPassword: password || undefined,
          startDate: startIso,
          endDate: endIso,
          notes: notes.trim(),
        });
        onSaved(`Zaktualizowano konto ${login.trim()}.`);
      } else {
        const startIso = startDate ? new Date(startDate).toISOString() : undefined;
        const res = await api.createAccount({
          login: login.trim(),
          accountId: accountId.trim(),
          password: password || undefined,
          startDate: startIso,
          durationDays: effectiveDays,
          durationHours: effectiveHours,
          durationMinutes: effectiveMinutes,
          notes: notes.trim(),
        });
        onSaved(
          `Dodano konto ${res.account.login} na ${formatDurationPl(effectiveDays, effectiveHours, effectiveMinutes)}.`
        );
      }
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się zapisać zmian.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-modal-title"
    >
      <div className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto bg-[#0B1323] border border-[#1D2E4E] sm:rounded-xl rounded-t-2xl">
        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-[#1D2E4E] sticky top-0 bg-[#0B1323] z-10">
          <h2 id="account-modal-title" className="text-base font-semibold text-[#E6ECF5]">
            {isEdit ? `Edytuj konto: ${account?.login}` : 'Nowe konto Nuvio TV'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-[#E6ECF5] hover:bg-[#101A2E] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="acc-login" className="block text-xs font-medium text-slate-300 mb-1.5">
                Login użytkownika
              </label>
              <input
                id="acc-login"
                type="text"
                required
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                placeholder="np. jan.kowalski"
                className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="acc-id" className="block text-xs font-medium text-slate-300 mb-1.5">
                Identyfikator konta
              </label>
              <input
                id="acc-id"
                type="text"
                required
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                placeholder="np. NUV-1042"
                className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="acc-password" className="block text-xs font-medium text-slate-300 mb-1.5">
              {isEdit ? 'Nowe hasło dostępowe (opcjonalnie)' : 'Hasło dostępowe (opcjonalnie)'}
            </label>
            <input
              id="acc-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={
                isEdit && account?.hasPassword
                  ? 'Zostaw puste, aby zachować obecne'
                  : 'Przechowywane wyłącznie jako skrót scrypt'
              }
              className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none"
            />
          </div>

          {!isEdit && (
            <div className="space-y-3">
              <div>
                <span className="block text-xs font-medium text-slate-300 mb-2">
                  Czas trwania abonamentu
                </span>
                <div className="grid grid-cols-3 gap-2">
                  {SUBSCRIPTION_PRESETS.map((days) => {
                    const active = !customDaysMode && durationDays === days && durationHours === 0 && durationMinutes === 0;
                    return (
                      <button
                        key={days}
                        type="button"
                        onClick={() => selectPreset(days, 0, 0)}
                        className={`min-h-[40px] px-3 py-2 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                            : 'bg-[#060A12] border-[#1D2E4E] text-slate-300 hover:border-[#2E4978] hover:text-white'
                        }`}
                      >
                        {formatDaysPl(days)}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setCustomDaysMode(true)}
                    className={`min-h-[40px] px-3 py-2 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                      customDaysMode
                        ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                        : 'bg-[#060A12] border-[#1D2E4E] text-slate-300 hover:border-[#2E4978] hover:text-white'
                    }`}
                  >
                    Własny
                  </button>
                </div>
              </div>

              <div>
                <span className="block text-[11px] text-slate-400 mb-1.5">
                  Szybki wybór (minuty i godziny)
                </span>
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                  {SHORT_DURATION_PRESETS.map((preset) => {
                    const active =
                      !customDaysMode &&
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
                            : 'bg-[#060A12] border-[#1D2E4E] text-slate-300 hover:border-[#2E4978] hover:text-white'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {customDaysMode && (
                <div className="grid grid-cols-3 gap-2.5 pt-1">
                  <div>
                    <label htmlFor="acc-custom-days" className="block text-xs text-slate-400 mb-1">
                      Dni
                    </label>
                    <input
                      id="acc-custom-days"
                      type="number"
                      min={0}
                      max={3650}
                      value={customDaysInput}
                      onChange={(e) => setCustomDaysInput(e.target.value)}
                      className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono tabular-nums text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="acc-custom-hours" className="block text-xs text-slate-400 mb-1">
                      Godziny
                    </label>
                    <input
                      id="acc-custom-hours"
                      type="number"
                      min={0}
                      max={87600}
                      value={customHoursInput}
                      onChange={(e) => setCustomHoursInput(e.target.value)}
                      className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono tabular-nums text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="acc-custom-minutes" className="block text-xs text-slate-400 mb-1">
                      Minuty
                    </label>
                    <input
                      id="acc-custom-minutes"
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
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="acc-start" className="block text-xs font-medium text-slate-300 mb-1.5">
                Data rozpoczęcia
              </label>
              <input
                id="acc-start"
                type="datetime-local"
                required
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
              />
            </div>

            {isEdit ? (
              <div>
                <label htmlFor="acc-end" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Data i godzina zakończenia
                </label>
                <input
                  id="acc-end"
                  type="datetime-local"
                  required
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
                />
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {[
                    { label: '+15 min', min: 15 },
                    { label: '+1 godz.', min: 60 },
                    { label: '+1 dzień', min: 1440 },
                  ].map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => bumpEditEndDate(item.min)}
                      className="px-2 py-1 rounded border border-[#1D2E4E] bg-[#060A12] hover:bg-[#101A2E] text-[11px] font-mono text-slate-300"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div>
                <span className="block text-xs font-medium text-slate-300 mb-1.5">
                  Wyliczone zakończenie
                </span>
                <div className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#101A2E] border border-[#1D2E4E] text-xs font-mono tabular-nums text-[#93C5FD] flex items-center">
                  {computedEndIso ? formatDateTimePl(computedEndIso) : '—'}
                </div>
              </div>
            )}
          </div>

          <div>
            <label htmlFor="acc-notes" className="block text-xs font-medium text-slate-300 mb-1.5">
              Notatka (opcjonalnie)
            </label>
            <textarea
              id="acc-notes"
              rows={2}
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Dodatkowe informacje dla administratora"
              className="w-full px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none resize-none"
            />
          </div>

          {error && (
            <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-3.5 py-2.5 text-xs text-red-200">
              {error}
            </div>
          )}

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2 border-t border-[#1D2E4E]">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 py-2 rounded-lg border border-[#1D2E4E] text-sm font-medium text-slate-300 hover:bg-[#101A2E] hover:text-white transition-colors"
            >
              Anuluj
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[42px] px-5 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-sm font-semibold text-white transition-colors"
            >
              {submitting ? 'Zapisywanie...' : isEdit ? 'Zapisz zmiany' : 'Dodaj konto'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
