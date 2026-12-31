import { useState } from 'react';
import { Lock, LogOut } from 'lucide-react';
import { logOut, signInWithGoogle } from '../lib/firebase';
import { BrandMark } from './BrandMark';

interface AuthGateProps {
  externalError?: string;
  signedInEmail?: string | null;
  onClearError?: () => void;
}

export function AuthGate({ externalError = '', signedInEmail = null, onClearError }: AuthGateProps) {
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const displayedError = error || externalError;

  async function handleGoogleSignIn() {
    setError('');
    onClearError?.();
    setSubmitting(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('Logowanie zostało anulowane.');
      } else if (code === 'auth/popup-blocked') {
        setError('Przeglądarka zablokowała okno logowania Google. Zezwól na wyskakujące okna i spróbuj ponownie.');
      } else if (code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : '';
        setError(
          `Ta domena (${host || 'bieżący adres'}) nie jest jeszcze dodana w Firebase Console → Authentication → Settings → Authorized domains.`
        );
      } else if (code === 'auth/operation-not-allowed') {
        setError('Logowanie przez Google jest wyłączone w Firebase Console → Authentication → Sign-in method.');
      } else if (code === 'auth/network-request-failed') {
        setError('Błąd połączenia sieciowego podczas logowania Google. Sprawdź internet i spróbuj ponownie.');
      } else {
        setError(
          code
            ? `Nie udało się zalogować przez konto Google (${code}). Spróbuj ponownie.`
            : 'Nie udało się zalogować przez konto Google. Spróbuj ponownie.'
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSwitchAccount() {
    setError('');
    onClearError?.();
    setSubmitting(true);
    try {
      await logOut();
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
            Centralny panel administracyjny z trwałym zapisem danych, licznikiem czasu na żywo, bramką proxy dla dodatków oraz automatyczną obsługą wygasających subskrypcji.
          </p>

          <div className="mt-10 pt-8 border-t border-[#1D2E4E] grid grid-cols-3 gap-6">
            <div>
              <div className="font-mono text-sm font-semibold text-[#60A5FA]">Google Sign-In</div>
              <div className="text-xs text-slate-400 mt-1">Bezpieczne logowanie bez haseł lokalnych</div>
            </div>
            <div>
              <div className="font-mono text-sm font-semibold text-[#60A5FA]">Trwała pamięć</div>
              <div className="text-xs text-slate-400 mt-1">Konta i ustawienia zachowane po restarcie</div>
            </div>
            <div>
              <div className="font-mono text-sm font-semibold text-[#60A5FA]">Ochrona dostępu</div>
              <div className="text-xs text-slate-400 mt-1">Pełna kontrola uprawnień administratora</div>
            </div>
          </div>
        </div>

        <div className="text-xs text-slate-500">
          Nuvio Account Manager PRO · Dostęp wyłącznie dla uprawnionych administratorów
        </div>
      </div>

      {/* Right sign-in column */}
      <div className="flex-1 lg:col-span-6 xl:col-span-5 flex flex-col justify-center items-center px-5 py-10 sm:px-8">
        <div className="w-full max-w-[400px]">
          <div className="lg:hidden mb-8">
            <BrandMark />
          </div>

          <div className="mb-7">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#60A5FA] mb-2">
              <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Panel administratora</span>
            </div>
            <h2 className="text-2xl font-bold tracking-tight text-[#E6ECF5]">
              Zaloguj się przez Google
            </h2>
            <p className="mt-2 text-sm text-slate-400 leading-relaxed">
              Zaloguj się swoim kontem Google, aby zarządzać kontami i abonamentami Nuvio. Pierwsze zalogowane konto otrzymuje rolę administratora.
            </p>
          </div>

          {displayedError && (
            <div
              role="alert"
              className="mb-5 rounded-lg bg-red-950/50 border border-red-800/70 px-3.5 py-3 text-xs text-red-200 leading-relaxed"
            >
              {displayedError}
            </div>
          )}

          <div className="space-y-3">
            {signedInEmail ? (
              <>
                <div className="rounded-lg bg-[#0B1323] border border-[#1D2E4E] px-4 py-3 text-xs text-slate-300">
                  Zalogowano jako: <span className="font-mono text-[#E6ECF5]">{signedInEmail}</span>
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSwitchAccount()}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] disabled:opacity-60 text-sm font-semibold text-slate-200 transition-colors flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" />
                  Wyloguj i wybierz inne konto
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleGoogleSignIn()}
                className="w-full min-h-[46px] px-4 py-2.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 disabled:cursor-not-allowed text-sm font-semibold text-white transition-colors flex items-center justify-center gap-3"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#FFFFFF"
                    d="M21.35 11.1h-9.18v2.92h5.27c-.23 1.24-.94 2.29-2 2.99v2.48h3.23c1.89-1.74 2.98-4.3 2.98-7.35 0-.69-.06-1.36-.3-2.04z"
                  />
                  <path
                    fill="#E2E8F0"
                    d="M12.17 21c2.7 0 4.97-.9 6.62-2.43l-3.23-2.48c-.9.6-2.05.96-3.39.96-2.61 0-4.82-1.76-5.61-4.13H3.23v2.57A9.99 9.99 0 0 0 12.17 21z"
                  />
                  <path
                    fill="#CBD5E1"
                    d="M6.56 12.92A5.99 5.99 0 0 1 6.24 11c0-.67.12-1.32.32-1.92V6.51H3.23A9.99 9.99 0 0 0 2.17 11c0 1.61.39 3.14 1.06 4.49l3.33-2.57z"
                  />
                  <path
                    fill="#FFFFFF"
                    d="M12.17 4.95c1.47 0 2.79.51 3.83 1.5l2.87-2.87C17.13 1.98 14.87 1 12.17 1A9.99 9.99 0 0 0 3.23 6.51l3.33 2.57c.79-2.37 3-4.13 5.61-4.13z"
                  />
                </svg>
                {submitting ? 'Logowanie...' : 'Kontynuuj z Google'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
