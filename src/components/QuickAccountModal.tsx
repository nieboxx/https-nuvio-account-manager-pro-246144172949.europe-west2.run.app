import { useState, type FormEvent } from 'react';
import { Check, Copy, MessageSquareText, Sparkles, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatDatePl } from '../lib/format';
import type { Account } from '../types';

interface QuickAccountModalProps {
  onClose: () => void;
  onCreated: (message: string) => void;
}

const DURATION_PRESETS = [
  { label: '7 dni', days: 7 },
  { label: '30 dni', days: 30 },
  { label: '90 dni', days: 90 },
  { label: '180 dni', days: 180 },
  { label: '365 dni', days: 365 },
];

const DEVICE_PRESETS = [
  { label: '1 urz.', value: 1 },
  { label: '2 urz.', value: 2 },
  { label: '3 urz.', value: 3 },
  { label: 'Bez limitu', value: 0 },
];

interface QuickCreatedResult {
  account: Account;
  generatedPassword: string;
  maxDevices: number;
  clientPortalUrl: string;
  allInOneManifestUrl: string;
  clientMessage: string;
  isPrivatePreviewHost: boolean;
}

export function QuickAccountModal({ onClose, onCreated }: QuickAccountModalProps) {
  const [login, setLogin] = useState('');
  const [durationDays, setDurationDays] = useState(30);
  const [maxDevices, setMaxDevices] = useState(2);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<QuickCreatedResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const res = await api.quickCreateAccount({
        ...(login.trim() ? { login: login.trim() } : {}),
        durationDays,
        maxDevices,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      setResult({
        account: res.account,
        generatedPassword: res.generatedPassword,
        maxDevices: res.maxDevices,
        clientPortalUrl: res.clientPortalUrl || `${window.location.origin}/klient`,
        allInOneManifestUrl: res.allInOneManifestUrl,
        clientMessage: res.clientMessage,
        isPrivatePreviewHost: res.isPrivatePreviewHost,
      });
      onCreated(`Utworzono gotowe konto Nuvio: ${res.account.login}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się utworzyć gotowego konta.');
    } finally {
      setSubmitting(false);
    }
  }

  async function copyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2200);
    } catch {
      setError('Nie udało się skopiować automatycznie. Zaznacz tekst ręcznie.');
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-account-title"
    >
      <div className="w-full sm:max-w-xl max-h-[92vh] overflow-y-auto bg-[#0B1323] border border-[#1D2E4E] sm:rounded-xl rounded-t-2xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2
            id="quick-account-title"
            className="text-base font-semibold text-[#E6ECF5] flex items-center gap-2"
          >
            <Sparkles className="w-4 h-4 text-[#60A5FA]" />
            {result ? `Gotowe konto: ${result.account.login}` : 'Utwórz gotowe konto Nuvio'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!result ? (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <p className="text-xs text-slate-400 leading-relaxed">
              Jednym kliknięciem wygenerujesz konto, silne hasło, limit urządzeń, link All-in-One
              oraz gotową wiadomość dla klienta do wklejenia na WhatsApp / SMS.
            </p>

            <div>
              <label htmlFor="quick-login" className="block text-xs font-medium text-slate-300 mb-1.5">
                Nazwa / login klienta (opcjonalnie)
              </label>
              <input
                id="quick-login"
                type="text"
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                placeholder="Zostaw puste, aby wygenerować automatycznie"
                maxLength={80}
                className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none"
              />
            </div>

            <div>
              <div className="text-xs font-medium text-slate-300 mb-1.5">Czas abonamentu</div>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {DURATION_PRESETS.map((preset) => {
                  const active = durationDays === preset.days;
                  return (
                    <button
                      key={preset.days}
                      type="button"
                      onClick={() => setDurationDays(preset.days)}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                        active
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : 'bg-[#060A12] border-[#1D2E4E] text-slate-300 hover:bg-[#101A2E]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              <input
                type="number"
                min={1}
                max={3650}
                value={durationDays}
                onChange={(e) => setDurationDays(Math.max(1, Number(e.target.value) || 1))}
                aria-label="Liczba dni abonamentu"
                className="w-32 min-h-[38px] px-3 py-1.5 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
              />
            </div>

            <div>
              <div className="text-xs font-medium text-slate-300 mb-1.5">
                Limit aktywnych urządzeń (30 min)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {DEVICE_PRESETS.map((preset) => {
                  const active = maxDevices === preset.value;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => setMaxDevices(preset.value)}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                        active
                          ? 'bg-[#1A2D52] border-[#3B82F6] text-white'
                          : 'bg-[#060A12] border-[#1D2E4E] text-slate-300 hover:bg-[#101A2E]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label htmlFor="quick-notes" className="block text-xs font-medium text-slate-300 mb-1.5">
                Notatka (opcjonalnie, np. cena / kontakt)
              </label>
              <input
                id="quick-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Np. Opłacone 30 zł BLIK"
                maxLength={500}
                className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg bg-red-950/50 border border-red-800/70 px-3.5 py-2.5 text-xs text-red-200"
              >
                {error}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#1D2E4E]">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-[#1D2E4E] text-xs font-medium text-slate-300 hover:bg-[#101A2E]"
              >
                Anuluj
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="min-h-[40px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-60"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {submitting ? 'Tworzenie...' : 'Utwórz gotowe konto'}
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <div className="rounded-lg bg-emerald-950/35 border border-emerald-700/60 p-3 text-xs text-emerald-200 leading-relaxed">
              Konto i link All-in-One zostały utworzone. Zapisz lub wyślij dane teraz — hasło i pełny
              token nie będą już ponownie wyświetlane.
            </div>

            {result.isPrivatePreviewHost && (
              <div className="rounded-lg bg-amber-950/40 border border-amber-700/60 p-3 text-xs text-amber-200 leading-relaxed">
                Uwaga: link wskazuje na prywatny adres podglądu lub <span className="font-mono">localhost</span>.
                Aby działał w aplikacji Nuvio, utwórz konto z publicznego adresu Render HTTPS.
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                <div className="text-slate-500 mb-0.5">Login</div>
                <div className="font-mono font-semibold text-[#E6ECF5] break-all">{result.account.login}</div>
              </div>
              <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                <div className="text-slate-500 mb-0.5">ID konta</div>
                <div className="font-mono font-semibold text-[#E6ECF5]">{result.account.accountId}</div>
              </div>
              <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                <div className="text-slate-500 mb-0.5">Hasło (jednorazowe)</div>
                <div className="font-mono font-semibold text-[#93C5FD] break-all select-all">
                  {result.generatedPassword}
                </div>
              </div>
              <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                <div className="text-slate-500 mb-0.5">Ważne do / limit</div>
                <div className="font-mono text-[#E6ECF5]">
                  {formatDatePl(result.account.endDate)} ·{' '}
                  {result.maxDevices > 0 ? `${result.maxDevices} urz.` : 'bez limitu'}
                </div>
              </div>
            </div>

            <div className="rounded-xl bg-[#0D1A33] border border-[#2563EB]/70 p-3.5 space-y-2">
              <div className="text-xs font-semibold text-white">Link dodatku All-in-One (Nuvio)</div>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-2.5">
                <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                  {result.allInOneManifestUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void copyText('link', result.allInOneManifestUrl)}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center justify-center gap-1.5 shrink-0"
                >
                  {copiedKey === 'link' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedKey === 'link' ? 'Skopiowano' : 'Kopiuj link'}
                </button>
              </div>
            </div>

            <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3 space-y-1.5">
              <div className="text-xs font-medium text-slate-300">
                Logowanie klienta (status konta i własny link)
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <a
                  href={result.clientPortalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] hover:underline break-all"
                >
                  {result.clientPortalUrl}
                </a>
                <button
                  type="button"
                  onClick={() => void copyText('portal', result.clientPortalUrl)}
                  className="min-h-[32px] px-3 py-1 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center justify-center gap-1.5 shrink-0"
                >
                  {copiedKey === 'portal' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedKey === 'portal' ? 'Skopiowano' : 'Kopiuj adres'}
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                  <MessageSquareText className="w-3.5 h-3.5 text-[#60A5FA]" />
                  Gotowa wiadomość dla klienta (WhatsApp / SMS)
                </span>
                <button
                  type="button"
                  onClick={() => void copyText('msg', result.clientMessage)}
                  className="min-h-[34px] px-3 py-1 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center gap-1.5 shrink-0"
                >
                  {copiedKey === 'msg' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedKey === 'msg' ? 'Skopiowano' : 'Kopiuj wiadomość'}
                </button>
              </div>
              <pre className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3 text-[11px] font-mono text-slate-200 whitespace-pre-wrap break-words max-h-48 overflow-y-auto select-all">
                {result.clientMessage}
              </pre>
            </div>

            {error && (
              <div role="alert" className="text-xs text-red-300">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-[#1D2E4E]">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white"
              >
                Gotowe
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
