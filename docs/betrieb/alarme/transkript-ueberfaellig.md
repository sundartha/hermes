# Alarm transkript-ueberfaellig

Regel: `docs/betrieb/grafana/alarmregeln.json`, Eintrag `transkript-ueberfaellig` (Schwelle und Fenster stehen nur dort). Messgröße: `hermes.transcript.overdue`. Der Lauf `transkript` (`src/anrufdaten/gespraechsverlauf-sql.ts`, geplant in `src/zeitsteuerung.js`) läuft jede Minute und zählt um die Zahl der Anrufe hoch, deren fälliges Transkript er nicht löschen konnte. Kann er die fälligen Transkripte gar nicht lesen, zählt er um 1 hoch.

## Symptom

Mindestens ein Transkript steht länger als 24 Stunden nach dem Ende des Anrufs (`call.ended_at`) oder nach dem Schließen (`call.transcript_closed_at`) noch in `transcript_segment`. Solange es steht, zählt jeder Lauf es erneut.

## Prüfen

1. In den Render-Logs nach `[transkript] loeschen fehlgeschlagen call=` suchen; Anruf-Kennung und Fehler stehen in der Zeile. Bekommt der Lauf keine Verbindung zur Datenbank, bricht er nach der ersten solchen Zeile ab und zählt die übrigen gefundenen Anrufe mit. Steht dort stattdessen `[transkript] lesen fehlgeschlagen:`, scheiterte schon die Suche nach fälligen Transkripten.
2. Offene Transkripte ansehen: `SELECT c.id, c.tenant_id, c.status, c.ended_at, c.transcript_closed_at FROM call c WHERE EXISTS (SELECT 1 FROM transcript_segment s WHERE s.call_id = c.id) AND (c.transcript_closed_at IS NOT NULL OR (c.status <> 'active' AND c.ended_at IS NOT NULL AND anruf_frist_lesbar(c.ended_at, '-infinity') <= now() - interval '24 hours'))`.

## Beheben

- Ursache des Fehlers aus der Log-Zeile beheben (Datenbank nicht erreichbar, Sperre, Zeitüberschreitung). Der nächste Lauf versucht es von selbst erneut.
- Bleibt der Fehler, das Transkript von Hand löschen: `DELETE FROM transcript_segment WHERE call_id = '<Kennung>'`, danach `UPDATE call SET transcript_closed_at = <jetzt als ISO-Text> WHERE id = '<Kennung>' AND transcript_closed_at IS NULL`.

## Eskalieren

Hilft das Beheben nicht, die Bereitschaft über den Alarmweg aus `docs/betrieb/bereitschaft.md` ansprechen. Ein stehendes Transkript verletzt die zugesagte Löschfrist.
