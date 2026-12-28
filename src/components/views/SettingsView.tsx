import { useState, type FormEvent } from 'react';
import type { AdminUser } from '../../types';
import { api, ApiError } from '../../lib/api';

interface SettingsViewProps {
  admin: AdminUser;
  onPasswordChanged: (message: string) => void;
}

export function SettingsView({ admin, onPasswordChanged }: SettingsViewProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setSuccess('');

    if (newPassword.length < 10) {
      setError('Nowe hasło musi mieć co najmniej 10 znaków.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('Nowe hasła nie są identyczne.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.changePassword({
        currentPassword,
        newPassword,
        confirmNewPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setSuccess(res.message);
      onPasswordChanged(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się zmienić hasła.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
          Ustawienia i bezpieczeństwo
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Informacje o aktywnej sesji administratora oraz zarządzanie hasłem dostępowym.
        </p>
      </div>

      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-3 text-sm">
        <h2 className="text-sm font-semibold text-[#E6ECF5] pb-3 border-b border-[#1D2E4E]">
          Aktywne konto administratora
        </h2>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Login</span>
          <span className="font-mono text-[#E6ECF5]">{admin.username}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Uprawnienia</span>
          <span className="text-emerald-400 font-medium">Administrator</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Źródło poświadczeń</span>
          <span className="text-slate-200">
            {admin.authMode === 'env' ? 'Zmienne środowiskowe serwera' : 'Baza danych (skrót scrypt)'}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Przechowywanie sesji</span>
          <span className="text-slate-200">Token Bearer w pamięci przeglądarki</span>
        </div>
      </section>

      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5">
        <h2 className="text-sm font-semibold text-[#E6ECF5] pb-3 border-b border-[#1D2E4E]">
          Zmiana hasła administratora
        </h2>

        {admin.authMode === 'env' ? (
          <p className="mt-4 text-sm text-slate-400 leading-relaxed">
            Hasło jest obecnie zarządzane przez zmienną środowiskową <span className="font-mono text-slate-300">ADMIN_PASSWORD</span>. Aby je zmienić, zaktualizuj konfigurację sekretów w środowisku serwera i zrestartuj aplikację.
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <div>
              <label htmlFor="pw-current" className="block text-xs font-medium text-slate-300 mb-1.5">
                Obecne hasło
              </label>
              <input
                id="pw-current"
                type="password"
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="pw-new" className="block text-xs font-medium text-slate-300 mb-1.5">
                Nowe hasło (min. 10 znaków)
              </label>
              <input
                id="pw-new"
                type="password"
                autoComplete="new-password"
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="pw-confirm" className="block text-xs font-medium text-slate-300 mb-1.5">
                Powtórz nowe hasło
              </label>
              <input
                id="pw-confirm"
                type="password"
                autoComplete="new-password"
                required
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none"
              />
            </div>

            {error && (
              <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-3.5 py-2.5 text-xs text-red-200">
                {error}
              </div>
            )}

            {success && (
              <div className="rounded-lg bg-emerald-950/40 border border-emerald-800/60 px-3.5 py-2.5 text-xs text-emerald-200">
                {success}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="min-h-[42px] px-5 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-sm font-semibold text-white transition-colors"
            >
              {submitting ? 'Zapisywanie...' : 'Zmień hasło'}
            </button>
          </form>
        )}
      </section>
    </div>
  );
}
