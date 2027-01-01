# Darmowy hosting 24/7 (0 zł / mies.)

Gotowy zestaw: **Render Free + GitHub Actions (ping co 10 min) + Neon PostgreSQL Free**.

Endpoint `/api/health` **nie odpytuje bazy danych**, dzięki czemu:
- **Render Free** pozostaje wybudzony 24/7 (limit 750 godz./mies. wystarcza na cały miesiąc),
- **Neon PostgreSQL Free** usypia się przy braku ruchu (oszczędza darmowe godziny i nie wygasa po 30 dniach jak darmowa baza na Renderze).

## Krok 1 — Wyślij zmiany do GitHub
1. W AI Studio kliknij przycisk **GitHub** i zatwierdź wysłanie zmian.
2. W swoim repozytorium na GitHub otwórz zakładkę **Actions** i upewnij się, że workflow **Keep Render server awake 24/7** jest włączony (możesz kliknąć **Run workflow**, aby przetestować od razu).
3. Render automatycznie wdroży nową wersję aplikacji.

## Krok 2 — Darmowa baza danych na zawsze (Neon.tech)
1. Wejdź na [https://neon.tech](https://neon.tech) i załóż darmowe konto (bez karty).
2. Utwórz projekt (region **Europe / Frankfurt**), skopiuj **Connection string** (zaczyna się od `postgresql://...`).
3. W panelu **Render → Twoja usługa → Environment** zamień wartość `DATABASE_URL` na skopiowany adres z Neon i zapisz (Render zrestartuje się i sam utworzy wszystkie tabele).
4. *(Jeśli masz już konta w starej bazie)*: przed podmianą `DATABASE_URL` pobierz kopię zapasową z panelu (**Alerty, Limity i Kopia → Pobierz kopię**) oraz eksport kont CSV.

## Krok 3 — Opcjonalny drugi ping (100% pewności)
Jeśli chcesz dodatkowe zabezpieczenie na wypadek opóźnień GitHub Actions:
1. Załóż darmowe konto na [https://cron-job.org](https://cron-job.org) (lub [https://uptimerobot.com](https://uptimerobot.com)).
2. Dodaj zadanie HTTP `GET` co **10 minut** na adres:
   ```
   https://https-nuvio-account-manager-pro-dick.onrender.com/api/health
   ```
   *(zamień na swój adres, jeśli zmienisz nazwę usługi na Renderze)*.

## Ważne ograniczenie planu 0 zł
- Działa bardzo dobrze dla panelu, zarządzania kontami i linków AIO/Stream (kiedy strumienie pochodzą z zewnętrznych źródeł).
- Darmowy Render ma limit **5 GB transferu miesięcznie** — nie nadaje się do puszczania ciężkich filmów bezpośrednio przez proxy WebDAV.
