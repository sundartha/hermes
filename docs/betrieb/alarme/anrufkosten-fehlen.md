# Alarm anrufkosten-fehlen

Regel: `docs/betrieb/grafana/alarmregeln.json`, Eintrag `anrufkosten-fehlen` (Schwelle und Fenster stehen nur dort). Messgröße: `hermes.cost.collect_failed` mit Attribut `quelle` (`elevenlabs`, `telnyx`, `ki`, `speicher`, `suche`; Liste `KOSTEN_QUELLE` in `src/utils/betriebsmessung.ts`). Der Lauf `src/billing/anrufkosten-lauf.ts` zählt je Anruf und Lauf, solange der Betrag von ElevenLabs fehlt; `src/billing/ki-kosten.ts` zählt für KI-Antworten, `src/billing/suche-kosten.ts` für Suchen im Gespräch, `src/billing/telnyx-kosten.ts` für jede Kostenmeldung von Telnyx ohne brauchbaren Betrag (`telnyx`).

## Symptom

Für mindestens einen beendeten Anruf fehlt ein Betrag, die Summe in `anruf_kosten_gesamt` ist dann unvollständig (`vollstaendig = false`). Oder sein Gespräch ließ sich bei ElevenLabs nicht löschen. Für Kunden ändert sich nichts: keine Grenze und kein Preis liest diese Kosten.

- `quelle="elevenlabs"`: ElevenLabs lieferte keinen brauchbaren Betrag (`cost_fiat`), oder das Gespräch ist noch nicht fertig (`gespraech_nicht_fertig`: Status weder `done` noch `failed`). Oder das Löschen des Gesprächs scheiterte (`loeschen_gescheitert:<Status>`, ohne Antwort `ohne_antwort`): Die Kosten stehen dann schon, das Transkript liegt noch bei ElevenLabs.
- `quelle="telnyx"`: Telnyx meldete die Kosten einer Leitung ohne brauchbaren Betrag (`[telnyx-kosten] Betrag unbrauchbar`). Dann fehlt eine Zeile in `anruf_telnyx_kosten`. Die übrigen Beträge des Anrufs stehen trotzdem da. Bleibt die Meldung ganz aus, löst das keinen Alarm aus; der Anruf ist in `anruf_kosten_gesamt` als unvollständig zu sehen.
- `quelle="ki"`: Eine KI-Antwort (Zusammenfassung, Übersetzung, Vorab-Briefing) ließ sich nicht ablegen, oder ein Vermerk in `anruf_ki_offen` ist noch offen (bis 72 Stunden alt).
- `quelle="suche"`: Exa nannte keinen Betrag, die Suche scheiterte oder das Ablegen scheiterte; nichts nachzuholen. Die Sicht erkennt eine fehlende Suche nicht, `vollstaendig` kann trotzdem `true` sein.
- `quelle="speicher"`: Lesen oder Schreiben der Datenbank im Lauf scheiterte.

## Prüfen

1. Im Panel der fehlenden Anrufkosten nach `quelle` aufschlüsseln.
2. In den Render-Logs nach `[anrufkosten]` und `[ki-kosten]` und `[suche-kosten]` suchen; `quelle`, `grund` und die Anruf-Kennung stehen in der Zeile. Kostenmeldungen von Telnyx stehen unter `[telnyx-kosten]`, auch solche zu einem unbekannten Anruf (`Anruf unbekannt`); die zählt der Alarm nicht.
3. Offene Vermerke ansehen: `SELECT id, call_id, zweck, modell, grund, erfasst_am FROM anruf_ki_offen`.
4. Bei `telnyx` die unvollständigen Anrufe ansehen: `SELECT g.call_id, call.direction, call.ended_at, g.elevenlabs_mikro_usd, g.telnyx_mikro_usd FROM anruf_kosten_gesamt g JOIN call ON call.id = g.call_id WHERE NOT g.vollstaendig AND call.answered_at IS NOT NULL AND call.status <> 'active' ORDER BY call.ended_at DESC`. `telnyx_mikro_usd` enthält nur gemeldete Beträge; früher gerechnete stehen getrennt in `telnyx_gerechnet_mikro_usd` und zählen nicht zur Summe.

## Beheben

- `telnyx`, Log-Zeile `[telnyx-kosten] Betrag unbrauchbar`: nichts nachzuholen, keinen Betrag schätzen; bei Häufung den Status von Telnyx prüfen.
- `elevenlabs`: Status von ElevenLabs und die Antwort des Gesprächs prüfen; der nächste Lauf versucht es erneut. In Produktion sind fehlende Kosten nur etwa einen Tag lang nachholbar, nicht 72 Stunden: Dann hat die Aufbewahrung bei ElevenLabs (`retention_days` in der Agent-Datei) das Gespräch in der Regel schon gelöscht. Nach dem ersten Ausrollen ohne Telnyx-Preisliste holt der Lauf auch vorher ausgelassene Anrufe der letzten 72 Stunden nach; der Alarm kann deshalb bis zu zwei Tage anschlagen und endet von selbst.
- `elevenlabs`, Grund `loeschen_gescheitert`: Status von ElevenLabs prüfen; jeder Lauf wiederholt das Löschen bis 72 Stunden nach Anrufende. Danach das Gespräch, falls es dort noch liegt, im ElevenLabs-Dashboard von Hand löschen.
- `speicher`: Datenbank und Verbindung prüfen.
- `suche`: nichts nachzuholen; bei Häufung den Status von Exa prüfen.
- `ki`, Grund `preis`: Modellpreis in `LLM_PRICES` eintragen (Form in `.env.example`) oder in `src/konfiguration/preise.ts` ergänzen.
- `ki`, Grund `nutzung`: Der Anbieter meldete keine Nutzung; die Summe des Anrufs bleibt unvollständig, nichts zu beheben.
- `ki`, Prozess vor dem Nachholen beendet: die Zeile aus der Log-Zeile `[ki-kosten]` von Hand nachtragen.

## Eskalieren

Hilft das Beheben nicht, die Bereitschaft über den Alarmweg aus `docs/betrieb/bereitschaft.md` ansprechen.
