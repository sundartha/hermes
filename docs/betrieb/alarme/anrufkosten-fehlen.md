# Alarm anrufkosten-fehlen

Regel: `docs/betrieb/grafana/alarmregeln.json`, Eintrag `anrufkosten-fehlen` (Schwelle und Fenster stehen nur dort). Messgröße: `hermes.cost.collect_failed` mit Attribut `quelle` (`elevenlabs`, `telnyx`, `ki`, `speicher`; Liste `KOSTEN_QUELLE` in `src/utils/betriebsmessung.ts`). Der Lauf `src/billing/anrufkosten-lauf.ts` zählt je Anruf und Lauf, solange etwas fehlt; `src/billing/ki-kosten.ts` zählt für KI-Antworten.

## Symptom

Für mindestens einen beendeten Anruf steht keine Zeile in `anruf_kosten` oder keine Summe in `anruf_kosten_gesamt`. Für Kunden ändert sich nichts: keine Grenze und kein Preis liest diese Kosten.

- `quelle="elevenlabs"`: ElevenLabs lieferte keinen brauchbaren Betrag (`cost_fiat`), beim ersten Wert oder bei der Nachprüfung.
- `quelle="telnyx"`: Die Telnyx-Kosten sind nicht berechenbar (Ziel ohne Eintrag in der Minutenpreistabelle, unklare Annahme, unbrauchbare Zeiten).
- `quelle="ki"`: Eine KI-Antwort (Zusammenfassung, Übersetzung, Vorab-Briefing) ließ sich nicht ablegen, oder ein Vermerk in `anruf_ki_offen` ist noch offen (bis 72 Stunden alt).
- `quelle="speicher"`: Lesen oder Schreiben der Datenbank im Lauf scheiterte.

## Prüfen

1. Im Panel der fehlenden Anrufkosten nach `quelle` aufschlüsseln.
2. In den Render-Logs nach `[anrufkosten]` und `[ki-kosten]` suchen; `quelle`, `grund` und die Anruf-Kennung stehen in der Zeile.
3. Offene Vermerke ansehen: `SELECT id, call_id, zweck, modell, grund, erfasst_am FROM anruf_ki_offen`.

## Beheben

- `telnyx`, Grund `kein_minutenpreis`: den belegten Preis aus der Telnyx-Rechnung als Eintrag in `src/billing/telnyx-minutenpreise.ts` nachtragen; der nächste Lauf schreibt die Zeile, solange das Ende höchstens 72 Stunden zurückliegt. Keinen Preis raten.
- `elevenlabs`: Status von ElevenLabs und die Antwort des Gesprächs prüfen; der nächste Lauf versucht es erneut.
- `speicher`: Datenbank und Verbindung prüfen.
- `ki`, Grund `preis`: Modellpreis in `src/konfiguration/preise.ts` ergänzen.
- `ki`, Grund `nutzung`: Der Anbieter meldete keine Nutzung; der Anruf bleibt ohne Gesamtkosten, nichts zu beheben.
- `ki`, Prozess vor dem Nachholen beendet: die Zeile aus der Log-Zeile `[ki-kosten]` von Hand nachtragen.

## Eskalieren

Hilft das Beheben nicht, die Bereitschaft über den Alarmweg aus `docs/betrieb/bereitschaft.md` ansprechen.
