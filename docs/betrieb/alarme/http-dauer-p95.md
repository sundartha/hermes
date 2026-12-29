# Alarm http-dauer-p95

Regel: `docs/betrieb/grafana/alarmregeln.json`, Eintrag `http-dauer-p95` (Schwelle und Dauer stehen nur dort). Messgröße: `hermes.http.server.duration`.

## Symptom

Antworten von Hermes werden langsam; Aufrufer und Dashboard merken Verzögerung.

## Prüfen

1. In Grafana unter „Explore“ die zehn langsamsten Routen abfragen, in Millisekunden:

   ```promql
   topk(10, histogram_quantile(0.95, sum by (le, route) (rate(hermes_http_server_duration_milliseconds_bucket[5m]))))
   ```

   Wie der Alarm zählt die Abfrage Produktion und Staging zusammen. Nur die Produktion zeigt sie mit `{instance=~"srv-d8m0fhflk1mc73bno570-.+"}` vor `[5m]`. Im Dashboard zeigt das Panel „HTTP-Anfragen je Route“, wie oft die Routen vorkommen, „Anfragen ohne Route“ den Anteil ohne Express-Muster.
2. Prüfen, ob gleichzeitig `eventloop-p99`, `db-pool-wartend` oder `anbieter-fehlerquote` feuern; dann ist deren Seite die Ursache.
3. Render-Logs des Dienstes auf Fehler und Neustarts ansehen.

## Beheben

- Ist ein Anbieter langsam: die Seite `anbieter-fehlerquote` befolgen.
- Ist der Pool voll: die Seite `db-pool-wartend` befolgen.
- Nach einem fehlerhaften Release im Render-Dashboard auf das vorige Deploy zurückrollen.

## Eskalieren

Hilft das Beheben nicht, die Bereitschaft über den Alarmweg aus `docs/betrieb/bereitschaft.md` ansprechen. Bei Gefahr für Kosten oder echte Anrufe zuerst den Kill-Switch `OUTBOUND_FROZEN` setzen (`docs/RUNBOOK-OUTBOUND.md`).
