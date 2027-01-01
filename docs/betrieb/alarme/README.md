# Alarmregeln: Anleitungen und Probe

Jede Regel in `docs/betrieb/grafana/alarmregeln.json` verweist über `runbook_url` auf eine Seite in diesem Ordner. Das Dashboard liegt in `docs/betrieb/grafana/dashboard.json`; `npm run betrieb-pruefen` hält beides mit den gelieferten Kennzahlen in Einklang.

## Nur die Produktion

Alle Regeln zählen nur Messwerte der Produktion. Dafür beginnt der Filter jeder Kennzahl mit `instance=~"srv-d8m0fhflk1mc73bno570-.+"`, weitere Filter folgen nach einem Komma. Fehlt das in einer Regel, schlägt `npm run betrieb-pruefen` fehl.

## Probe

Ein Mensch führt die Probe aus, sobald Grafana-Zugang und die Standard-Notification-Policy mit Slack-Kontaktpunkt vorhanden sind (Weg: `docs/betrieb/bereitschaft.md`).

1. `dashboard.json` und alle drei Regeldateien von Hand in Grafana importieren (Import-Funktion von Grafana); die Regeln tragen keinen Empfänger.
2. Eine Regel mit Testdaten auslösen, zum Beispiel die Schwelle in Grafana vorübergehend unter den aktuellen Messwert setzen.
3. Prüfen, dass über die Standard-Notification-Policy ein Vorfall im Slack-Kontaktpunkt ankommt und die Meldung auf die Seite der Regel verweist.
4. Schwelle zurücksetzen und das Ergebnis im Issue #3369 festhalten.

## Kennzahl-Namen

Grafana Cloud hängt bei OTLP die Einheit an den Namen (`ms` wird `_milliseconds`, `s` wird `_seconds`; Quelle: https://grafana.com/docs/grafana-cloud/send-data/otlp/otlp-format-considerations/). Dashboard und Regeln nennen deshalb Kennzahlen mit Einheit mit dieser Endung; `scripts/betrieb-pruefen.mjs` leitet sie aus der Einheit der Messgröße im Code ab.

## Betriebs-Regeln

`docs/betrieb/grafana/betriebsregeln.json` enthält die Regeln zu Heartbeat, Alter der Warteschlange, Leitungskapazität und gescheitertem Speichern. Jede Regel hat eine Seite in diesem Ordner; `npm run betrieb-pruefen` prüft Seiten, Kennzahlnamen im Ausdruck und Schwelle, Dauer und `noDataState` gegen das Feld `soll`. Die Schwellen sind ein Vorschlag, der durch Messung zu bestätigen ist. Die Regeldateien werden von Hand in Grafana importiert (Import-Funktion von Grafana); eine nicht importierte Datei alarmiert nicht.

## Anruf-Regeln

`docs/betrieb/grafana/anrufregeln.json` enthält die Regeln zur Anrufqualität mit Burn-Rate-Fenstern und wird wie die anderen Regeldateien importiert. Jede Regel hat eine Seite in diesem Ordner; `npm run betrieb-pruefen` prüft Seiten und Ausdruck gegen das Feld `burnrate`. Mit `node scripts/betrieb-pruefen.mjs --probe <json>` lässt sich mit erfundenen Werten ausprobieren, welches Fensterpaar auslöst.

## Datenschutz-Regel

`transkript-ueberfaellig` in `docs/betrieb/grafana/alarmregeln.json` feuert, sobald der Minutenlauf ein fälliges Transkript nicht löschen konnte. Die Seite `transkript-ueberfaellig.md` sagt, was zu prüfen ist.
