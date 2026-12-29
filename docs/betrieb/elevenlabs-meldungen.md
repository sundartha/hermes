# Meldungen von ElevenLabs einrichten

Lehnt Telnyx einen Anruf schon beim Wählen ab, meldet ElevenLabs das an `POST /webhooks/elevenlabs/meldungen`. Hermes beendet den Anruf dann sofort mit dem Grund (besetzt, keine Antwort, abgelehnt). Ohne diese Einrichtung startet Hermes normal, und ein solcher Anruf endet erst über die Frist von 268 Sekunden.

Die Einrichtung ist Handarbeit, einmal je Umgebung, Staging zuerst. Staging und Produktion haben je einen eigenen Webhook und ein eigenes Geheimnis.

## Einrichten

Die Reihenfolge zählt: Der Agent bekommt den Webhook erst, wenn Hermes das Geheimnis kennt. Sonst lehnt Hermes jede Meldung mit 403 ab, und ElevenLabs schaltet einen Webhook nach 10 oder mehr Fehlern in Folge ab, wenn die letzte erfolgreiche Zustellung mehr als 7 Tage zurückliegt oder es nie eine gab.

1. Bei ElevenLabs einen Webhook mit HMAC-Signatur anlegen, Adresse `<Adresse des Servers>/webhooks/elevenlabs/meldungen`. Das Geheimnis zeigt ElevenLabs beim Anlegen an.
2. Beim Webhook die Wiederholungen einschalten. Dann übersteht eine Meldung einen kurzen Ausfall (503). Doppelte Zustellung ist unschädlich.
3. Das Geheimnis im Render-Dashboard beim Dienst des Servers als `ELEVENLABS_WEBHOOK_SECRET` eintragen und ausrollen.
4. Erst danach den Webhook dem Agenten zuordnen: In `elevenlabs/agent_configs/<umgebung>.json` unter `platform_settings.workspace_overrides` ergänzen, mergen und ausrollen. Nur in der Oberfläche von ElevenLabs eingetragen, ginge die Zuordnung beim nächsten Ausrollen verloren.

   ```json
   "webhooks": {
     "post_call_webhook_id": "<Kennung des Webhooks>",
     "events": ["call_initiation_failure"]
   }
   ```

## Prüfen

- Bei ElevenLabs steht der Webhook auf eingeschaltet, und die letzte Zustellung hat 200.
- Im Log des Servers steht nach einem beendeten Anruf `[el-meldung] anrufstart gescheitert call=… grund=…`.

## Es kommt nichts an

1. Zuerst bei ElevenLabs nachsehen, ob der Webhook noch eingeschaltet ist, und ihn sonst wieder einschalten.
2. Steht im Log `[el-meldung] abgelehnt grund=signatur`, passen die Geheimnisse nicht zusammen: `ELEVENLABS_WEBHOOK_SECRET` bei Render fehlt, ist noch nicht ausgerollt oder gehört zum Webhook der anderen Umgebung.
3. Steht dort `[el-meldung] nicht verarbeitet`, war die Datenbank nicht erreichbar. ElevenLabs wiederholt die Meldung, wenn die Wiederholungen eingeschaltet sind.

Ein Tausch des Geheimnisses folgt `docs/betrieb/geheimnis-tausch.md`.
