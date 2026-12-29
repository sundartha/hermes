# Alarm anbieter-fehlerquote

Regel: `docs/betrieb/grafana/alarmregeln.json`, Eintrag `anbieter-fehlerquote` (Schwelle und Dauer stehen nur dort). Messgröße: `hermes.anbieter.aufrufe`.

## Symptom

Aufrufe an Telnyx, ElevenLabs, die Sprachmodelle (`anthropic` oder `openai-kompatibel`) oder andere Anbieter scheitern oder laufen in Zeitüberschreitung (Attribut `ergebnis` ungleich `ok`).

Die Vorgänge `gespraech-abfragen` und `gespraech-beenden` bei ElevenLabs zählen in der Quote nicht mit. Hermes fragt jedes laufende Gespräch alle paar Sekunden ab. Das würde einen Ausfall bei anderen Aufrufen verdecken, und nachts könnte ein einzelnes verschwundenes Gespräch den Alarm auslösen.

## Prüfen

1. Im Panel nach Attribut `anbieter` und `vorgang` aufschlüsseln, um den Anbieter zu finden. Bei Sprachmodellen nennt `vorgang` den Zweck: `zusammenfassung`, `uebersetzung`, `oberflaechentexte` oder `briefing`.
2. Statusseite des betroffenen Anbieters ansehen.
3. Prüfen, ob `ergebnis` `429` (Drosselung) oder `zeitueberschreitung` ist.

## Beheben

- Liegt es am Anbieter: abwarten und Anbieter-Status beobachten.
- Bei Drosselung die Last senken.
- Bei abgelaufenem oder falschem Schlüssel den Wert im Render-Dashboard neu setzen (Namen in `.env.example`).

## Eskalieren

Hilft das Beheben nicht, die Bereitschaft über den Alarmweg aus `docs/betrieb/bereitschaft.md` ansprechen. Bei Gefahr für Kosten oder echte Anrufe zuerst den Kill-Switch `OUTBOUND_FROZEN` setzen (`docs/RUNBOOK-OUTBOUND.md`).
