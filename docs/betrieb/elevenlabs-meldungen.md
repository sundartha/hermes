# Meldungen von ElevenLabs einrichten

ElevenLabs schickt zwei Ereignisse an `POST /webhooks/elevenlabs/meldungen`:

| Ereignis in der Agent-Datei | Meldung | Was Hermes damit macht | Ohne die Meldung |
|---|---|---|---|
| `call_initiation_failure` | `call_initiation_failure`: Telnyx hat einen Anruf schon beim Wählen abgelehnt | beendet den Anruf sofort mit dem Grund (besetzt, keine Antwort, abgelehnt) | Der Anruf endet erst über die Frist von 268 Sekunden |
| `transcript` | `post_call_transcription`: das fertige Gespräch samt Kosten | speichert Gespräch und Betrag und erstellt sofort das Ergebnis; gibt es nichts auszuwerten, speichert es nur den Betrag und merkt das Löschen bei ElevenLabs vor | Hermes liest das Gespräch selbst bei ElevenLabs, frühestens 60 Sekunden nach dem Auflegen; gibt es nichts auszuwerten, fehlt der Betrag und Hermes löscht das Gespräch dort nicht |

Das Ereignis `audio` bleibt aus: Hermes bekommt keine Tonaufnahmen. Ohne diese Einrichtung startet Hermes normal.

Die Einrichtung ist Handarbeit, einmal je Umgebung, Staging zuerst. Staging und Produktion haben je einen eigenen Webhook und ein eigenes Geheimnis.

## Einrichten

Die Reihenfolge zählt: Der Agent bekommt den Webhook erst, wenn Hermes das Geheimnis kennt. Sonst lehnt Hermes jede Meldung mit 403 ab, und ElevenLabs schaltet einen Webhook nach 10 oder mehr Fehlern in Folge ab, wenn die letzte erfolgreiche Zustellung mehr als 7 Tage zurückliegt oder es nie eine gab.

1. Bei ElevenLabs einen Webhook mit HMAC-Signatur anlegen, Adresse `<Adresse des Servers>/webhooks/elevenlabs/meldungen`. Das Geheimnis zeigt ElevenLabs beim Anlegen an.
2. Beim Webhook die Wiederholungen einschalten. Hermes antwortet mit 503, wenn es kurz ausfällt oder der Anruf bei ihm noch läuft. ElevenLabs schickt die Meldung dann nach 30 s, 2, 8 und 30 min erneut. Doppelte Zustellung ist unschädlich.
3. Das Geheimnis im Render-Dashboard beim Dienst des Servers als `ELEVENLABS_WEBHOOK_SECRET` eintragen und ausrollen.
4. Erst danach den Webhook dem Agenten zuordnen: In `elevenlabs/agent_configs/<umgebung>.json` unter `platform_settings.workspace_overrides` ergänzen, mergen und ausrollen. Nur in der Oberfläche von ElevenLabs eingetragen, ginge die Zuordnung beim nächsten Ausrollen verloren.

   ```json
   "webhooks": {
     "post_call_webhook_id": "<Kennung des Webhooks>",
     "events": ["call_initiation_failure", "transcript"]
   }
   ```

## Prüfen

- Bei ElevenLabs steht der Webhook auf eingeschaltet, und die letzte Zustellung hat 200.
- Im Log des Servers steht nach einem beim Wählen abgelehnten Anruf `[el-meldung] anrufstart gescheitert call=… grund=…`.
- Nach einem geführten Gespräch steht dort `[el-meldung] gespraech uebernommen call=…`.

## Protokollzeilen zum fertigen Gespräch

Keine Zeile enthält Gesprächstext.

| Zeile | Bedeutung |
|---|---|
| `[el-meldung] gespraech uebernommen call=…` | Gespräch gespeichert, das Ergebnis entsteht |
| `[el-meldung] kosten uebernommen call=…` | Der Anruf wird nicht oder nicht noch einmal ausgewertet. Hermes hat nur die Kosten verarbeitet: Der Betrag steht da, oder er fehlt in der Meldung und ist bei einem angenommenen Anruf als fehlend vermerkt (`docs/betrieb/alarme/anrufkosten-fehlen.md`) |
| `[el-meldung] gespraech spaeter call=… grund=anruf_laeuft` | Der Anruf ist bei Hermes noch nicht beendet. Antwort 503, das ist normal: ElevenLabs schickt die Meldung erneut |
| `[el-meldung] gespraech spaeter call=… grund=nicht_gesichert` | Das Speichern des Gesprächs oder des Betrags ist gescheitert, oder Hermes bearbeitet das Ergebnis gerade. Antwort 503 |
| `[el-meldung] uebergangen grund=gespraech_nicht_fertig` | Die Meldung nennt kein beendetes Gespräch. Antwort 200 ohne Wirkung |
| `[el-meldung] uebergangen grund=unbekannte_form` | Anderes Ereignis oder unlesbarer Inhalt. Antwort 200 ohne Wirkung |

Ist das Gespräch unbekannt, antwortet Hermes mit 200 und schreibt nichts.

## Es kommt nichts an

Ergebnisse kommen dann später: Hermes liest das Gespräch 60 Sekunden nach dem Auflegen selbst. Ist es dann noch nicht fertig oder scheitert das Lesen oder Speichern, liest Hermes es ein letztes Mal am Ende der Wartezeit (`ERGEBNIS_WARTEZEIT_MS`, Vorgabe 10 Minuten). Dazwischen fragt es nicht. Ist das Gespräch auch dann nicht fertig oder scheitert dieser letzte Abruf, ist keine Auswertung möglich.

1. Zuerst bei ElevenLabs nachsehen, ob der Webhook noch eingeschaltet ist, und ihn sonst wieder einschalten.
2. Steht im Log `[el-meldung] abgelehnt grund=signatur`, passen die Geheimnisse nicht zusammen: `ELEVENLABS_WEBHOOK_SECRET` bei Render fehlt, ist noch nicht ausgerollt oder gehört zum Webhook der anderen Umgebung.
3. Steht dort `[el-meldung] nicht verarbeitet`, war die Datenbank nicht erreichbar. ElevenLabs wiederholt die Meldung, wenn die Wiederholungen eingeschaltet sind.

Ein Tausch des Geheimnisses folgt `docs/betrieb/geheimnis-tausch.md`.
