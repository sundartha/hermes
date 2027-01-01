# Alarm abgewiesene-aufrufe

Regel: `docs/betrieb/grafana/alarmregeln.json`, Eintrag `abgewiesene-aufrufe` (Schwelle und Fenster stehen nur dort). Messgröße: `hermes.http.server.duration` mit `status_class` `429`, nur aus der Produktion. Die Schwelle ist ein Vorschlag und wird nach den ersten Messungen angepasst.

## Symptom

Hermes weist gehäuft Aufrufe mit 429 ab. Besucher, Kunden oder angebundene Dienste kommen nicht durch, oder jemand greift an.

## Prüfen

1. In Grafana unter „Explore“ die Abweisungen der letzten 15 Minuten je Weg abfragen:

   ```promql
   sum by (route, method) (sum_over_time((hermes_http_server_duration_milliseconds_count{instance=~"srv-d8m0fhflk1mc73bno570-.+",status_class="429"} - (hermes_http_server_duration_milliseconds_count{instance=~"srv-d8m0fhflk1mc73bno570-.+",status_class="429"} offset 1m <= hermes_http_server_duration_milliseconds_count{instance=~"srv-d8m0fhflk1mc73bno570-.+",status_class="429"} or hermes_http_server_duration_milliseconds_count{instance=~"srv-d8m0fhflk1mc73bno570-.+",status_class="429"} * 0))[15m:1m]))
   ```

2. Zum Vergleich alle Antworten je Weg und Klasse abfragen:

   ```promql
   sum by (route, method, status_class) (sum_over_time((hermes_http_server_duration_milliseconds_count{instance=~"srv-d8m0fhflk1mc73bno570-.+"} - (hermes_http_server_duration_milliseconds_count{instance=~"srv-d8m0fhflk1mc73bno570-.+"} offset 1m <= hermes_http_server_duration_milliseconds_count{instance=~"srv-d8m0fhflk1mc73bno570-.+"} or hermes_http_server_duration_milliseconds_count{instance=~"srv-d8m0fhflk1mc73bno570-.+"} * 0))[15m:1m]))
   ```

3. Mit den beiden Abschnitten unten entscheiden, welcher Fall vorliegt.

### `route` lesen

Weist eine Grenze ab, bevor Hermes die Route gefunden hat, steht in `route` ein Muster des Pfads:

- Lange Pfade enden nach drei Teilen mit `…`. Gute Antworten auf demselben Weg können deshalb etwas anders heißen, zum Beispiel `/api/calls/:callId` statt `/api/calls/:id`.
- `:id` ersetzt Werte, aber auch feste Pfadteile ab 16 Zeichen. `/api/:id` kann `/api/minutenverbrauch` sein, `/.well-known/:id` die OAuth-Auskunft. `:id` ist also kein Zeichen für einen Angriff.
- `andere` heißt: Seit dem Start wurden schon 50 verschiedene unbekannte Pfade abgewiesen, und auch diesen Pfad kannte Hermes noch nicht. Das spricht für einen Scan. Schon erreichte Routen und ausgelieferte Webseiten behalten in der Regel ihren Namen.

Adressen von Besuchern stehen bewusst nicht in den Messwerten.

### Die Fälle unterscheiden

- **Angriff:** viele verschiedene oder erfundene Pfade, `andere`, viele `4xx` daneben, oder ein einzelner Pfad, auf dem die guten Antworten nicht mitsteigen.
- **Zu enge Grenze:** echte Wege wie Anmeldung (`/auth/…`), Kasse (`/api/self-service/…`), Webseiten oder `/mcp`, auf denen auch die guten Antworten (`2xx`, `3xx`) steigen.
- **Falscher Schlüssel:** `POST /webhooks/elevenlabs/init` bekommt 429 nur nach vielen Aufrufen mit falschem Schlüssel. Entweder rät jemand, oder der Schlüssel bei ElevenLabs passt nicht mehr zu dem von Hermes. Dann scheitern eingehende Anrufe.
- **Schutzgrenze für Anrufe:** `POST /api/calls` bekommt 429 auch bei zu vielen gleichzeitigen Anrufen, am Stundenlimit und am Ziellimit (`src/anrufe/outbound-gates.ts`). Diese Grenzen schützen Angerufene und Geld und arbeiten dann wie gewollt.
- **Fehlalarm:** Fehlten die Messwerte der Produktion länger als 5 Minuten, zählt die Abfrage beim Wiederkommen den ganzen Stand als neu. Zeigen die Panels in dieser Zeit eine Lücke, ist nichts zu tun.

## Beheben

- Zu enge Grenze: die zuständige Grenze im Code suchen. Die allgemeine Grenze je Adresse steht in `src/app.js` (`RATE_LIMIT_PER_MIN`), die der Anmeldung in `src/wiring/web-login.js` (`LOGIN_RATE_LIMIT_PER_MIN`), die von `POST /mcp` in `src/mcp/mcp-rate-limit.ts`. Ob ein Grenzwert steigt, entscheidet ein Mensch.
- Angriff: Die Grenze tut, was sie soll. Keine Grenze lockern oder abschalten. Leiden auch echte Besucher, eskalieren.
- Falscher Schlüssel: `ELEVENLABS_INIT_WEBHOOK_TOKEN` bei Hermes und ElevenLabs vergleichen.
- Schutzgrenze für Anrufe: nichts lockern.

## Eskalieren

Hilft das Beheben nicht, die Bereitschaft über den Alarmweg aus `docs/betrieb/bereitschaft.md` ansprechen. Bei Gefahr für Kosten oder echte Anrufe zuerst den Kill-Switch `OUTBOUND_FROZEN` setzen (`docs/RUNBOOK-OUTBOUND.md`).
