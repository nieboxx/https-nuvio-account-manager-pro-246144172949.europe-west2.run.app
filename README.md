# Nuvio Account Manager PRO

Nowoczesny panel administracyjny (backend + frontend) do bezpiecznego zarządzania kontami użytkowników Nuvio TV, abonamentami, odliczaniem pozostałego czasu oraz historią zmian. Cały interfejs działa w języku polskim i jest dostosowany do komputerów oraz telefonów Android.

## Najważniejsze funkcje

- **Panel administratora** — dostęp wyłącznie dla administratora po uwierzytelnieniu po stronie serwera.
- **Zarządzanie kontami** — dodawanie, edycja, usuwanie, ręczne blokowanie/odblokowywanie, wyszukiwanie i filtrowanie.
- **Elastyczne abonamenty** — okresy 7, 30, 90, 180, 365 dni lub własna liczba dni (1–3650) z możliwością przedłużenia od obecnej daty wygaśnięcia albo ustawienia od teraz.
- **Licznik czasu na żywo** — dokładne odliczanie dni, godzin, minut i sekund zsynchronizowane z zegarem serwera.
- **Automatyczne wygaśnięcia** — proces serwerowy oznacza konta jako wygasłe, zapisuje zdarzenie w historii, tworzy powiadomienie administratora i wywołuje adapter Nuvio TV.
- **Historia i eksport** — historia abonamentów, pełny dziennik zdarzeń oraz eksport listy kont do pliku CSV (UTF-8 z zabezpieczeniem przed wstrzykiwaniem formuł).
- **Trwała baza danych** — relacyjna baza SQLite (`node:sqlite`, tryb WAL, klucze obce, wyłącznie zapytania parametryzowane). Baza produkcyjna startuje całkowicie pusta (bez przykładowych kont).
- **Uczciwy adapter Nuvio TV** — wydzielony moduł w `server/integrations/nuvioAdapter.ts`, który nie zakłada nieudokumentowanego API i nie symuluje połączeń zewnętrznych.

## Wymagania

- **Node.js** `>= 22.5` (aplikacja korzysta z wbudowanego modułu `node:sqlite` oraz natywnego uruchamiania `node server.ts`).
- **npm** `>= 10`.

## Instalacja i uruchomienie krok po kroku

1. **Zainstaluj zależności**
   ```bash
   npm install
   ```

2. **Utwórz plik konfiguracyjny `.env`**
   ```bash
   cp .env.example .env
   ```
   Uzupełnij w pliku `.env` wybrane ustawienia (szczególnie `DATABASE_PATH` oraz opcjonalnie `ADMIN_USERNAME` i `ADMIN_PASSWORD`). Nigdy nie commituj pliku `.env` do repozytorium.

3. **Uruchom aplikację w trybie deweloperskim**
   ```bash
   npm run dev
   ```
   Aplikacja będzie dostępna pod adresem `http://localhost:3000`.

4. **Pierwsze logowanie administratora**
   - Jeśli zmienna `ADMIN_PASSWORD` **nie** jest ustawiona, przy pierwszym otwarciu aplikacji pojawi się formularz jednorazowej konfiguracji konta administratora. Hasło (min. 10 znaków) zostanie zapisane w bazie wyłącznie jako skrót `scrypt` z losową solą, a formularz zostanie trwale zablokowany.
   - Jeśli ustawisz `ADMIN_USERNAME` i `ADMIN_PASSWORD` w pliku `.env` (zalecane w chmurze), aplikacja użyje tych danych i pominie formularz inicjalizacji.

5. **Budowanie i uruchomienie produkcyjne**
   ```bash
   npm run build
   NODE_ENV=production npm start
   ```

## Bezpieczeństwo

- Hasła administratora oraz opcjonalne hasła dostępowe kont użytkowników są przechowywane wyłącznie jako skróty `scrypt` z losową 16-bajtową solą i weryfikowane przy użyciu `crypto.timingSafeEqual`.
- Tokeny sesji (`Authorization: Bearer`) są generowane kryptograficznie (`crypto.randomBytes(32)`), trzymane po stronie przeglądarki wyłącznie w pamięci aplikacji (nie w `localStorage`), a w bazie zapisywany jest tylko ich skrót `SHA-256`.
- Wszystkie endpointy administracyjne (`/api/*`) wymagają ważnej sesji administratora po stronie serwera.
- Logowanie i inicjalizacja administratora są chronione ograniczeniem liczby prób (rate limiting).
- Wszystkie zapytania SQL używają parametrów wiązanych, a dane wejściowe są walidowane przez schematy `zod`.
- Eksport CSV neutralizuje wartości rozpoczynające się od znaków `=`, `+`, `-`, `@`, `\t`, `\r`.

## Zewnętrzne REST API v1

Aplikacja udostępnia chronione kluczami zewnętrzne REST API pod ścieżką `/api/v1` (do integracji z botami, systemami płatności lub własnymi skryptami). Klucze API generujesz w zakładce **API** w panelu administratora. Pełna wartość klucza wyświetlana jest tylko raz, a w bazie przechowywany jest wyłącznie jej skrót `SHA-256`.

Klucz przekazuj w nagłówku `X-API-Key: nvp_...` lub `Authorization: Bearer nvp_...`.

Główne endpointy:
- `GET /api/v1/health` — publiczny status API.
- `GET /api/v1/openapi.json` — specyfikacja OpenAPI 3.0.3.
- `GET /api/v1/status` — statystyki kont (`accounts:read`).
- `GET /api/v1/accounts` — lista kont z filtrami i paginacją (`accounts:read`).
- `GET /api/v1/accounts/:identifier/verify` — szybka weryfikacja ważności dostępu (`accounts:read`).
- `POST /api/v1/accounts` — dodawanie konta (`accounts:write`).
- `PATCH /api/v1/accounts/:identifier` — edycja konta (`accounts:write`).
- `POST /api/v1/accounts/:identifier/renew` — przedłużenie abonamentu (`subscriptions:renew`).
- `POST /api/v1/accounts/:identifier/status` — zmiana statusu (`accounts:write`).
- `DELETE /api/v1/accounts/:identifier` — usunięcie konta (`accounts:delete`).
- `GET /api/v1/history` — historia abonamentów i dziennik zdarzeń (`history:read`).

Limit bezpieczeństwa wynosi 120 zapytań na minutę na klucz.

## Integracja z Nuvio TV

Aplikacja posiada wbudowany, konfigurowalny moduł integracyjny (`server/integrations/nuvioAdapter.ts`) obsługujący dwa realne tryby pracy (ustawiane bezpośrednio w zakładce **Integracja Nuvio** lub przez zmienne środowiskowe):

1. **Nuvio TV / Supabase Admin API (`supabase_admin`)** — zgodny z architekturą oficjalnego serwera Nuvio TV (`https://api.nuvio.tv`) oraz własnych instancji self-hosted:
   - `GET /auth/v1/health` — test połączenia.
   - `GET /auth/v1/admin/users/{uuid}` — sprawdzanie stanu konta.
   - `PUT /auth/v1/admin/users/{uuid}` (`ban_duration`) — automatyczne blokowanie po wygaśnięciu i odblokowywanie po odnowieniu.
   - *Uwaga:* blokowanie kont wymaga administracyjnego klucza `service_role` (publiczny klucz `publishable` nie daje uprawnień administracyjnych), a identyfikator konta (`accountId`) musi być UUID użytkownika w Supabase Auth.
2. **Własny Webhook HTTP (`custom_http`)** — wysyła zdarzenia `POST` (`ping`, `account.block`, `account.unblock`, `account.sync`) na podany adres HTTPS z opcjonalnym podpisem `X-Nuvio-Signature-256` (HMAC-SHA256) oraz tokenem Bearer.

Sekrety integracji są przechowywane wyłącznie po stronie serwera (nigdy nie trafiają do przeglądarki), a wszystkie wychodzące adresy URL są walidowane pod kątem wymuszenia HTTPS i blokady sieci prywatnych/lokalnych.

## Dodatek do aplikacji Nuvio

Aplikacja udostępnia osobiste, instalowalne dodatki zgodne ze standardem manifestów **Nuvio / Stremio** (`manifest.json`):

1. W panelu administratora otwórz zakładkę **Dodatek Nuvio**.
2. Przy wybranym koncie kliknij **Generuj link** i skopiuj pełny adres zakończony na `/manifest.json`.
3. W aplikacji Nuvio przejdź do **Ustawienia → Dodatki (Addons)**, wklej adres i zatwierdź instalację.

Każdy link wykorzystuje osobny token (`nad_...`), którego w bazie danych przechowywany jest wyłącznie skrót `SHA-256`. Link można w każdej chwili zregenerować lub unieważnić. Katalog `nmp-status` oraz karty szczegółów `nmp:status:<accountId>` pobierają aktualny stan abonamentu bezpośrednio z bazy danych z nagłówkiem `Cache-Control: no-store`. Nagłówki CORS (`*`) są włączone wyłącznie dla publicznych ścieżek `/addon/*`.

## Wdrożenie w chmurze (Docker / Cloud Run / VPS)

Projekt zawiera gotowy plik `Dockerfile` (obraz `node:22-alpine`, użytkownik bez uprawnień root, wbudowany `HEALTHCHECK` na `/api/health`).

```bash
docker build -t nuvio-account-manager-pro .
docker run -d \
  -p 3000:3000 \
  -v nuvio_data:/app/data \
  -e ADMIN_USERNAME=admin \
  -e ADMIN_PASSWORD="TwojeSilneHaslo123!" \
  --name nuvio-manager \
  nuvio-account-manager-pro
```

**Ważne przy wdrożeniu w chmurze:** zamontuj trwały wolumen pod ścieżką wskazaną w `DATABASE_PATH` (domyślnie `/app/data/nuvio.db`), aby dane SQLite były zachowywane pomiędzy restartami i wdrożeniami kontenera.
