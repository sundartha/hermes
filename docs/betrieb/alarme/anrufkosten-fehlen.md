# Alarm anrufkosten-fehlen

Regel: `docs/betrieb/grafana/alarmregeln.json`, Eintrag `anrufkosten-fehlen` (Schwelle und Fenster stehen nur dort). Messgröße: `hermes.cost.collect_failed` mit Attribut `quelle` (`elevenlabs`, `telnyx`, `ki`, `speicher`, `suche`; Liste `KOSTEN_QUELLE` in `src/utils/betriebsmessung.ts`). Der Lauf `src/billing/anrufkosten-lauf.ts` zählt je Anruf und Lauf, solange etwas fehlt, `telnyx` dagegen je Anruf nur einmal; `src/billing/ki-kosten.ts` zählt für KI-Antworten, `src/billing/suche-kosten.ts` für Suchen im Gespräch, `src/billing/telnyx-kosten.ts` für jede Kostenmeldung von Telnyx ohne brauchbaren Betrag (ebenfalls `telnyx`).

## Symptom

Für mindestens einen beendeten Anruf steht keine Zeile in `anruf_kosten` oder keine Summe in `anruf_kosten_gesamt`, oder sein Gespräch ließ sich bei ElevenLabs nicht löschen. Für Kunden ändert sich nichts: keine Grenze und kein Preis liest diese Kosten.

- `quelle="elevenlabs"`: ElevenLabs lieferte keinen brauchbaren Betrag (`cost_fiat`), oder das Gespräch ist noch nicht fertig (`gespraech_nicht_fertig`: Status weder `done` noch `failed`). Oder das Löschen des Gesprächs scheiterte (`loeschen_gescheitert:<Status>`, ohne Antwort `ohne_antwort`): Die Kosten stehen dann schon, das Transkript liegt noch bei ElevenLabs.
- `quelle="telnyx"`: Die Telnyx-Kosten sind nicht berechenbar (Ziel ohne Eintrag in der Minutenpreistabelle, unklare Annahme, unbrauchbare Zeiten). Der Lauf meldet den Anruf einmal, vermerkt den Grund in `call.kosten_unbestimmbar` und versucht ihn nicht erneut. Der Alarm endet deshalb von selbst, auch wenn die Kosten weiter fehlen. Oder Telnyx meldete die Kosten einer Leitung ohne brauchbaren Betrag (`[telnyx-kosten] Betrag unbrauchbar`): Dann fehlt eine Zeile in `anruf_telnyx_kosten`, die Summe in `anruf_kosten_gesamt` ist davon nicht betroffen.
- `quelle="ki"`: Eine KI-Antwort (Zusammenfassung, Übersetzung, Vorab-Briefing) ließ sich nicht ablegen, oder ein Vermerk in `anruf_ki_offen` ist noch offen (bis 72 Stunden alt).
- `quelle="suche"`: Exa nannte keinen Betrag, die Suche scheiterte oder das Ablegen scheiterte; nichts nachzuholen.
- `quelle="speicher"`: Lesen oder Schreiben der Datenbank im Lauf scheiterte.

## Prüfen

1. Im Panel der fehlenden Anrufkosten nach `quelle` aufschlüsseln.
2. In den Render-Logs nach `[anrufkosten]` und `[ki-kosten]` und `[suche-kosten]` suchen; `quelle`, `grund` und die Anruf-Kennung stehen in der Zeile. Kostenmeldungen von Telnyx stehen unter `[telnyx-kosten]`, auch solche zu einem unbekannten Anruf (`Anruf unbekannt`); die zählt der Alarm nicht.
3. Offene Vermerke ansehen: `SELECT id, call_id, zweck, modell, grund, erfasst_am FROM anruf_ki_offen`.
4. Bei `telnyx` die abgelegten Anrufe ansehen: `SELECT id, direction, ended_at, kosten_unbestimmbar FROM call WHERE kosten_unbestimmbar IS NOT NULL AND NOT EXISTS (SELECT 1 FROM anruf_kosten WHERE call_id = call.id) ORDER BY ended_at DESC`.

## Beheben

- `telnyx`, Grund `kein_minutenpreis`: den belegten Preis aus der Telnyx-Rechnung als Eintrag in `src/billing/telnyx-minutenpreise.ts` nachtragen und ausliefern. Der nächste Lauf erkennt den Preis und schreibt die Zeile von selbst, solange das Ende höchstens 72 Stunden zurückliegt und ElevenLabs das Gespräch noch hat (siehe `elevenlabs`). Keinen Preis raten.
- `telnyx`, Grund `annahme_unklar` oder `zeiten_unbrauchbar`: nichts nachzuholen, die Kosten dieses Anrufs bleiben unbekannt.
- `telnyx`, Log-Zeile `[telnyx-kosten] Betrag unbrauchbar`: nichts nachzuholen; bei Häufung den Status von Telnyx prüfen.
- `elevenlabs`: Status von ElevenLabs und die Antwort des Gesprächs prüfen; der nächste Lauf versucht es erneut. In Produktion sind fehlende Kosten nur etwa einen Tag lang nachholbar, nicht 72 Stunden: Dann hat die Aufbewahrung bei ElevenLabs (`retention_days` in der Agent-Datei) das Gespräch in der Regel schon gelöscht.
- `elevenlabs`, Grund `loeschen_gescheitert`: Status von ElevenLabs prüfen; jeder Lauf wiederholt das Löschen bis 72 Stunden nach Anrufende. Danach das Gespräch, falls es dort noch liegt, im ElevenLabs-Dashboard von Hand löschen.
- `speicher`: Datenbank und Verbindung prüfen.
- `suche`: nichts nachzuholen; bei Häufung den Status von Exa prüfen.
- `ki`, Grund `preis`: Modellpreis in `LLM_PRICES` eintragen (Form in `.env.example`) oder in `src/konfiguration/preise.ts` ergänzen.
- `ki`, Grund `nutzung`: Der Anbieter meldete keine Nutzung; der Anruf bleibt ohne Gesamtkosten, nichts zu beheben.
- `ki`, Prozess vor dem Nachholen beendet: die Zeile aus der Log-Zeile `[ki-kosten]` von Hand nachtragen.

## Eskalieren

Hilft das Beheben nicht, die Bereitschaft über den Alarmweg aus `docs/betrieb/bereitschaft.md` ansprechen.
