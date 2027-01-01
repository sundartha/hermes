# Alarm anrufkosten-fehlen

Regel: `docs/betrieb/grafana/alarmregeln.json`, Eintrag `anrufkosten-fehlen` (Schwelle und Fenster stehen nur dort). Messgröße: `hermes.cost.collect_failed` mit Attribut `quelle` (`elevenlabs`, `telnyx`, `ki`, `speicher`, `suche`, `loeschen`; Liste `KOSTEN_QUELLE` in `src/utils/betriebsmessung.ts`). Fehlt der Betrag von ElevenLabs, zählt `elevenlabs` je angenommenem Anruf genau einmal, sobald das Ergebnis feststeht oder, bei einem Anruf ohne Auswertung, sobald die Meldung von ElevenLabs keinen brauchbaren Betrag nennt (`src/billing/gespraech-kosten.ts`); den Zeitpunkt hält `call.elevenlabs_kosten_fehlen_gemeldet_am` fest. Der Lauf `src/billing/anrufkosten-lauf.ts` zählt `loeschen` je Anruf und Lauf, solange das Löschen des Gesprächs scheitert. `src/billing/ki-kosten.ts` zählt für KI-Antworten, `src/billing/suche-kosten.ts` für Suchen im Gespräch. Fehlt ein Betrag von Telnyx, zählt `telnyx` je Anruf genau einmal: sofort bei einer Kostenmeldung ohne brauchbaren Betrag (`src/billing/telnyx-kosten.ts`), sonst eine Stunde nach dem Ende eines angenommenen Anrufs (`src/billing/anrufkosten-lauf.ts`). Den Zeitpunkt hält `call.telnyx_kosten_fehlen_gemeldet_am` fest.

## Symptom

Für mindestens einen beendeten Anruf fehlt ein Betrag, die Summe in `anruf_kosten_gesamt` ist dann unvollständig (`vollstaendig = false`). Oder sein Gespräch ließ sich bei ElevenLabs nicht löschen. Für Kunden ändert sich nichts: keine Grenze und kein Preis liest diese Kosten.

- `quelle="elevenlabs"`: Zu einem angenommenen Anruf steht kein Betrag von ElevenLabs da. Das Ergebnis für den Kunden hängt nicht daran. Der Alarm endet von selbst, auch wenn der Betrag weiter fehlt. Gründe:
  - `cost_fiat_…`: Das fertige Gespräch nennt keinen brauchbaren Betrag.
  - `gespraech_nicht_fertig`: Bis zum Ende der Wartezeit (`ERGEBNIS_WARTEZEIT_MS`) stand der Status weder auf `done` noch auf `failed`.
  - `gespraech_nicht_gelesen`: ElevenLabs lieferte das Gespräch bis dahin nicht, oder das Transkript war schon gelöscht.
  - `gespraech_nicht_gesichert`, `speichern_gescheitert`: Hermes konnte das Gespräch oder den Betrag bis dahin nicht speichern.
- `quelle="loeschen"`: Das Löschen des Gesprächs bei ElevenLabs scheiterte (`loeschen_gescheitert:<Status>`, ohne Antwort `ohne_antwort`). Die Kosten stehen schon, das Transkript liegt noch bei ElevenLabs. Ein einzelner Fehlschlag löst keinen Alarm aus.
- `quelle="telnyx"`: Telnyx meldete die Kosten einer Leitung ohne brauchbaren Betrag (`[telnyx-kosten] Betrag unbrauchbar`), oder zu mindestens einer Leitung eines angenommenen Anrufs kam binnen einer Stunde nach dem Ende keine Meldung (`[anrufkosten] quelle=telnyx grund=keine_kostenmeldung`). Dann fehlt eine Zeile in `anruf_telnyx_kosten`. Die übrigen Beträge des Anrufs stehen trotzdem da. Der Alarm endet von selbst, auch wenn der Betrag weiter fehlt. Ein nicht angenommener Anruf ohne Meldung löst keinen Alarm aus.
- `quelle="ki"`: Eine KI-Antwort (Zusammenfassung, Übersetzung, Vorab-Briefing) ließ sich nicht ablegen, oder ein Vermerk in `anruf_ki_offen` ist noch offen (bis 72 Stunden alt).
- `quelle="suche"`: Exa nannte keinen Betrag, die Suche scheiterte oder das Ablegen scheiterte; nichts nachzuholen. Die Sicht erkennt eine fehlende Suche nicht, `vollstaendig` kann trotzdem `true` sein.
- `quelle="speicher"`: Lesen oder Schreiben der Datenbank im Lauf scheiterte, oder der Vermerk über einen fehlenden Betrag von ElevenLabs.

## Prüfen

1. Im Panel der fehlenden Anrufkosten nach `quelle` aufschlüsseln.
2. In den Render-Logs nach `[anrufkosten]` und `[ki-kosten]` und `[suche-kosten]` suchen; `quelle`, `grund` und die Anruf-Kennung stehen in der Zeile. Kostenmeldungen von Telnyx stehen unter `[telnyx-kosten]`, auch solche zu einem unbekannten Anruf (`Anruf unbekannt`); die zählt der Alarm nicht.
3. Offene Vermerke ansehen: `SELECT id, call_id, zweck, modell, grund, erfasst_am FROM anruf_ki_offen`.
4. Bei `telnyx` die unvollständigen Anrufe ansehen: `SELECT g.call_id, call.direction, call.ended_at, g.elevenlabs_mikro_usd, g.telnyx_mikro_usd FROM anruf_kosten_gesamt g JOIN call ON call.id = g.call_id WHERE NOT g.vollstaendig AND call.answered_at IS NOT NULL AND call.status <> 'active' ORDER BY call.ended_at DESC`. `telnyx_mikro_usd` enthält nur gemeldete Beträge; früher gerechnete stehen getrennt in `telnyx_gerechnet_mikro_usd` und zählen nicht zur Summe.

## Beheben

- `telnyx`, Log-Zeile `[telnyx-kosten] Betrag unbrauchbar`: nichts nachzuholen, keinen Betrag schätzen; bei Häufung den Status von Telnyx prüfen.
- `telnyx`, Log-Zeile mit `grund=keine_kostenmeldung`: Im Telnyx-Portal prüfen, ob „Enable Call Cost“ an den Apps „Hermes Call Control“ (ausgehend) und „Hermes“ (eingehend) eingeschaltet ist. Danach unter `[telnyx-kosten]` nach `Anruf unbekannt` und `ablegen fehlgeschlagen` suchen. Ist beides in Ordnung, den Status von Telnyx prüfen. Keinen Betrag schätzen. Kommt die Meldung später, steht der Betrag von selbst am Anruf.
- `elevenlabs`, Grund `cost_fiat_…`: Status von ElevenLabs und die Antwort des Gesprächs prüfen. Hermes fragt nicht noch einmal; nichts nachzuholen, keinen Betrag schätzen.
- `elevenlabs`, Grund `gespraech_…`: Status von ElevenLabs prüfen und in den Render-Logs nach `[el-outbound]` und `[ergebnis]` mit der Anruf-Kennung suchen.
- `elevenlabs`, Grund `speichern_gescheitert`: Datenbank prüfen; die Ursache steht unter `[anrufkosten] Betrag von ElevenLabs nicht gespeichert`.
- `loeschen`: Status von ElevenLabs prüfen; jeder Lauf wiederholt das Löschen bis 72 Stunden nach Anrufende. Danach das Gespräch, falls es dort noch liegt, im ElevenLabs-Dashboard von Hand löschen.
- `speicher`: Datenbank und Verbindung prüfen.
- `suche`: nichts nachzuholen; bei Häufung den Status von Exa prüfen.
- `ki`, Grund `preis`: Modellpreis in `LLM_PRICES` eintragen (Form in `.env.example`) oder in `src/konfiguration/preise.ts` ergänzen.
- `ki`, Grund `nutzung`: Der Anbieter meldete keine Nutzung; die Summe des Anrufs bleibt unvollständig, nichts zu beheben.
- `ki`, Prozess vor dem Nachholen beendet: die Zeile aus der Log-Zeile `[ki-kosten]` von Hand nachtragen.

## Eskalieren

Hilft das Beheben nicht, die Bereitschaft über den Alarmweg aus `docs/betrieb/bereitschaft.md` ansprechen.
