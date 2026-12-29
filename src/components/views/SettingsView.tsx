import { ShieldCheck } from 'lucide-react';
import type { AdminUser } from '../../types';

interface SettingsViewProps {
  admin: AdminUser;
}

export function SettingsView({ admin }: SettingsViewProps) {
  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
          Ustawienia i bezpieczeństwo
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Informacje o aktywnej sesji administratora i sposobie logowania do panelu.
        </p>
      </div>

      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-3 text-sm">
        <h2 className="text-sm font-semibold text-[#E6ECF5] pb-3 border-b border-[#1D2E4E]">
          Aktywne konto administratora
        </h2>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Adres e-mail</span>
          <span className="font-mono text-[#E6ECF5] truncate">{admin.email || admin.username}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Uprawnienia</span>
          <span className="text-emerald-400 font-medium">Administrator</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">Metoda logowania</span>
          <span className="text-slate-200">Konto Google</span>
        </div>
      </section>

      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 flex items-start gap-3">
        <ShieldCheck className="w-5 h-5 text-[#60A5FA] shrink-0 mt-0.5" />
        <div className="space-y-1 text-sm">
          <h2 className="font-semibold text-[#E6ECF5]">Zarządzanie dostępem</h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            Logowanie do panelu jest chronione przez Twoje konto Google. Aby zmienić hasło lub włączyć weryfikację dwuetapową, zaktualizuj ustawienia bezpieczeństwa w swoim koncie Google. Tylko pierwszy zarejestrowany administrator ma dostęp do edycji kont i ustawień.
          </p>
        </div>
      </section>
    </div>
  );
}
