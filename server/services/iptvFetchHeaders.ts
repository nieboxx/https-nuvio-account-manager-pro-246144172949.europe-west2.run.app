export const IPTV_HEADER_PROFILES: ReadonlyArray<Record<string, string>> = [
  {
    'User-Agent': 'VLC/3.0.20 LibVLC/3.0.20',
  },
  {
    'User-Agent': 'TiviMate/4.7.0 (Linux; Android 11)',
  },
  {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Accept-Language': 'pl-PL,pl;q=0.9,en;q=0.8',
  },
];

export async function fetchWithIptvFallback(
  url: string,
  accept: string,
  timeoutMs: number,
): Promise<Response> {
  let lastResponse: Response | null = null;
  for (let i = 0; i < IPTV_HEADER_PROFILES.length; i++) {
    const profile = IPTV_HEADER_PROFILES[i]!;
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: accept,
        ...profile,
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status !== 403 && response.status !== 406) {
      return response;
    }

    lastResponse = response;
    if (i < IPTV_HEADER_PROFILES.length - 1) {
      await response.body?.cancel().catch(() => {});
    }
  }
  return lastResponse!;
}

export function formatIptvHttpError(
  label: string,
  status: number,
): string {
  if (status === 403) {
    return `${label} odpowiedział kodem HTTP 403 (zablokował połączenie z serwera chmurowego lub odrzucił dostęp). Pobierz plik .m3u na telefon/komputer i użyj zakładki „Wklej M3U” → „Wgraj plik .m3u”.`;
  }
  return `${label} odpowiedział kodem HTTP ${status}.`;
}
