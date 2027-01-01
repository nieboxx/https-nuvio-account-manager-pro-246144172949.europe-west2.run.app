import { useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import type { ProxyAddonLink } from '../types';

export interface GeneratedAddonLinkData {
  login: string;
  accountId: string;
  allInOneManifestUrl?: string;
  manifestUrl: string;
  webdavManifestUrl?: string;
  proxyLinks: ProxyAddonLink[];
  isPrivatePreviewHost: boolean;
  rotated?: boolean;
  revokedCount?: number;
}

interface GeneratedAddonLinkModalProps {
  data: GeneratedAddonLinkData;
  onClose: () => void;
  onCopySuccess?: () => void;
  onCopyError?: () => void;
}

export function GeneratedAddonLinkModal({
  data,
  onClose,
  onCopySuccess,
  onCopyError,
}: GeneratedAddonLinkModalProps) {
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  async function handleCopyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      onCopySuccess?.();
      setTimeout(() => setCopiedUrl((prev) => (prev === url ? null : prev)), 2500);
    } catch {
      onCopyError?.();
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="addon-url-title"
    >
      <div className="w-full max-w-xl bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h3 id="addon-url-title" className="text-base font-semibold text-[#E6ECF5]">
            {data.rotated
              ? `Nowy link po rotacji: ${data.login}`
              : `Link dodatku gotowy: ${data.login}`}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-amber-300 leading-relaxed">
          Skopiuj ten adres teraz — wklej go w aplikacji Nuvio w zakładce{' '}
          <span className="font-semibold">Ustawienia → Dodatki</span>. Ze względów
          bezpieczeństwa pełny token nie będzie już ponownie wyświetlany.
        </p>

        {data.rotated && (
          <div className="rounded-lg bg-emerald-950/35 border border-emerald-700/60 p-3 text-xs text-emerald-200 leading-relaxed">
            {data.revokedCount && data.revokedCount > 0
              ? `Poprzedni token został natychmiast unieważniony (liczba unieważnionych: ${data.revokedCount}). Konto i abonament pozostały bez zmian.`
              : 'Wygenerowano nowy token dla tego konta. Konto i abonament pozostały bez zmian.'}
          </div>
        )}

        {data.isPrivatePreviewHost && (
          <div className="rounded-lg bg-amber-950/40 border border-amber-700/60 p-3 text-xs text-amber-200 leading-relaxed">
            Ten link wskazuje na prywatny adres podglądu lub{' '}
            <span className="font-mono">localhost</span>. Aplikacja Nuvio nie pobierze z niego{' '}
            <span className="font-mono">manifest.json</span> — po opublikowaniu lub wdrożeniu na
            publicznym HTTPS wygeneruj link ponownie z publicznego adresu.
          </div>
        )}

        <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-1">
          {data.allInOneManifestUrl && (
            <div className="rounded-xl bg-[#0D1A33] border border-[#2563EB]/70 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white">
                  1 wspólny link AIO & Stream (All-in-One)
                </span>
              </div>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                Wklej tylko ten jeden adres w Nuvio — łączy status konta, podłączone dodatki
                zewnętrzne (np. AIOStreams, AIOMetadata) oraz aktywne serwery WebDAV z pamięcią
                podręczną dla maksymalnej stabilności.
              </p>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                  {data.allInOneManifestUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyUrl(data.allInOneManifestUrl!)}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center justify-center gap-1.5 shrink-0"
                >
                  {copiedUrl === data.allInOneManifestUrl ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedUrl === data.allInOneManifestUrl ? 'Skopiowano' : 'Kopiuj 1 link'}
                </button>
              </div>
            </div>
          )}

          <details className="rounded-lg border border-[#1D2E4E] bg-[#080F1D] p-3 space-y-3">
            <summary className="text-xs font-medium text-slate-300 cursor-pointer select-none hover:text-white">
              Opcjonalnie: osobne linki dla poszczególnych modułów
            </summary>

            <div className="space-y-3 pt-2">
              <div>
                <div className="text-[11px] font-medium text-slate-400 mb-1.5">
                  Dodatek statusu abonamentu
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                  <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                    {data.manifestUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl(data.manifestUrl)}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                  >
                    {copiedUrl === data.manifestUrl ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedUrl === data.manifestUrl ? 'Skopiowano' : 'Kopiuj'}
                  </button>
                </div>
              </div>
              {data.webdavManifestUrl && (
                <div className="space-y-1">
                  <div className="text-[11px] text-[#60A5FA] font-medium">
                    WebDAV (manifest.json)
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                    <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                      {data.webdavManifestUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl(data.webdavManifestUrl!)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                    >
                      {copiedUrl === data.webdavManifestUrl ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedUrl === data.webdavManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </details>

          {data.proxyLinks.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-[#1D2E4E]">
              <div className="text-[11px] font-medium text-slate-300">
                Linki przez bramkę proxy (odcinane po wygaśnięciu czasu)
              </div>
              {data.proxyLinks.map((pLink) => (
                <div key={pLink.proxyId} className="space-y-1">
                  <div className="text-[11px] text-[#60A5FA] font-medium">{pLink.name}</div>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                    <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                      {pLink.manifestUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl(pLink.manifestUrl)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                    >
                      {copiedUrl === pLink.manifestUrl ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedUrl === pLink.manifestUrl ? 'Skopiowano' : 'Kopiuj'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="text-xs text-slate-400 leading-relaxed">
          {data.rotated
            ? 'Zawsze podmień link na urządzeniu klienta na nowy powyższy adres.'
            : 'Poprzednie aktywne tokeny pozostały ważne. Aby unieważnić stary link, użyj rotacji linku.'}
        </div>

        <div className="flex justify-end pt-2 border-t border-[#1D2E4E]">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-4 py-2 rounded-lg border border-[#1D2E4E] text-sm font-medium text-slate-200 hover:bg-[#101A2E]"
          >
            Gotowe
          </button>
        </div>
      </div>
    </div>
  );
}
