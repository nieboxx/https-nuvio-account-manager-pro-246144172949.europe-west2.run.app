import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import type { AdminUser, AuthStatus } from '../types';
import { api, ApiError, setAuthToken } from '../lib/api';
import { BrandMark } from './BrandMark';

interface AuthGateProps {
  authStatus: AuthStatus;
  onAuthenticated: (admin: AdminUser, serverTime: string) => void;
}

export function AuthGate({ authStatus, onAuthenticated }: AuthGateProps) {
  const isSetup = authStatus.needsSetup;

  const [username, setUsername] = useState(isSetup ? 'admin' : '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      if (isSetup) {
        if (password.length < 10) {
          setError('Hasło administratora musi mieć co najmniej 10 znaków.');
          setSubmitting(false);
          return;
        }
        if (password !== confirmPassword) {
          setError('Podane hasła nie są identyczne.');
          setSubmitting(false);
          return;
        }
        const res = await api.setupAdmin({ username: username.trim(), password, confirmPassword });
        setAuthToken(res.token);
        onAuthenticated(res.admin, res.serverTime);
      } else {
        const res = await api.login({ username: username.trim(), password });
        setAuthToken(res.token);
        onAuthenticated(res.admin, res.serverTime);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Nie udało się nawiązać połączenia z serwerem.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#060A12] text-[#E6ECF5] flex flex-col lg:grid lg:grid-cols-12">
      {/* Left architectural brand panel on desktop */}
      <div className="hidden lg:flex lg:col-span-6 xl:col-span-7 bg-[#09101D] border-r border-[#1D2E4E] p-12 xl:p-16 flex-col justify-between">
        <div>
          <BrandMark />
        </div>

        <div className="max-w-xl">
          <h1 className="text-3xl xl:text-4xl font-bold tracking-tight text-[#E6ECF5] leading-[1.15] [text-wrap:balance]">
            Bezpieczne zarządzanie kontami i abonamentami Nuvio TV
          </h1>
          <p className="mt-5 text-[15px] leading-relaxed text-slate-400">
            Centralny panel administracyjny z autoryzacją po stronie serwera, szyfrowanym przechowywaniem skrótów haseł, licznikiem czasu w czasie rzeczywistym i automatyczną obsługą wygasających subskrypcji.
          </p>

          <div className="mt-10 pt-8 border-t border-[#1D2E4E] grid grid-cols-3 gap-6">
            <div>
              <div className="font-mono text-sm font-semibold text-[#60A5FA]">scrypt</div>
              <div className="text-xs text-slate-400 mt-1">Skróty haseł z losową solą</div>
            </div>
            <div>
              <div className="font-mono text-sm font-semibold text-[#60A5FA]">SQLite WAL</div>
              <div className="text-xs text-slate-400 mt-1">Trwała baza danych na serwerze</div>
            </div>
            <div>
              <div className="font-mono text-sm font-semibold text-[#60A5FA]">Bearer API</div>
              <div className="text-xs text-slate-400 mt-1">Sesje wyłącznie w pamięci</div>
            </div>
          </div>
        </div>

        <div className="text-xs text-slate-500">
          Nuvio Account Manager PRO · Dostęp wyłącznie dla uprawnionych administratorów
        </div>
      </div>

      {/* Right form column */}
      <div className="flex-1 lg:col-span-6 xl:col-span-5 flex flex-col justify-center items-center px-5 py-10 sm:px-8">
        <div className="w-full max-w-[400px]">
          <div className="lg:hidden mb-8">
            <BrandMark />
          </div>

          <div className="mb-7">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#60A5FA] mb-2">
              {isSetup ? (
                <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
              ) : (
                <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
              )}
              <span>{isSetup ? 'Pierwsze uruchomienie' : 'Panel administratora'}</span>
            </div>
            <h2 className="text-2xl font-bold tracking-tight text-[#E6ECF5]">
              {isSetup ? 'Utwórz konto administratora' : 'Zaloguj się do panelu'}
            </h2>
            <p className="mt-2 text-sm text-slate-400 leading-relaxed">
              {isSetup
                ? 'Brak skonfigurowanego administratora. Ustaw pierwsze dane logowania — hasło zostanie zapisane wyłącznie jako bezpieczny skrót.'
                : authStatus.envManaged
                  ? 'Użyj danych administratora skonfigurowanych w zmiennych środowiskowych serwera.'
                  : 'Wprowadź swoje dane logowania, aby zarządzać kontami i subskrypcjami.'}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="auth-username" className="block text-xs font-medium text-slate-300 mb-1.5">
                Login administratora
              </label>
              <input
                id="auth-username"
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="np. admin"
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg bg-[#0B1323] border border-[#1D2E4E] text-sm text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none transition-colors"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1.5">
                Hasło {isSetup ? '(min. 10 znaków)' : ''}
              </label>
              <div className="relative">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={isSetup ? 'new-password' : 'current-password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••"
                  className="w-full min-h-[44px] pl-3.5 pr-11 py-2.5 rounded-lg bg-[#0B1323] border border-[#1D2E4E] text-sm text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Ukryj hasło' : 'Pokaż hasło'}
                  className="absolute right-0 top-0 h-full w-11 flex items-center justify-center text-slate-400 hover:text-[#E6ECF5] transition-colors"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {isSetup && (
              <div>
                <label htmlFor="auth-confirm" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Powtórz hasło
                </label>
                <input
                  id="auth-confirm"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••••"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg bg-[#0B1323] border border-[#1D2E4E] text-sm text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none transition-colors"
                />
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-lg bg-red-950/50 border border-red-800/70 px-3.5 py-2.5 text-xs text-red-200 leading-relaxed"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full min-h-[44px] mt-2 px-4 py-2.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 disabled:cursor-not-allowed text-sm font-semibold text-white transition-colors whitespace-nowrap"
            >
              {submitting
                ? isSetup
                  ? 'Tworzenie konta...'
                  : 'Logowanie...'
                : isSetup
                  ? 'Zapisz administratora i otwórz panel'
                  : 'Zaloguj się'}
            </button>
          </form>

          {isSetup && (
            <p className="mt-6 text-xs text-slate-500 leading-relaxed">
              Po zapisaniu pierwszego administratora ten formularz zostanie trwale zablokowany. Dla wdrożeń produkcyjnych możesz również zdefiniować <span className="font-mono text-slate-400">ADMIN_USERNAME</span> i <span className="font-mono text-slate-400">ADMIN_PASSWORD</span> w środowisku serwera.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
