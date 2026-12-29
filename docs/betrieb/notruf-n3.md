# Notruf N3: Minutengrenze eines Mandanten oder Kostenalarm

Prüfliste: Kennung N3 in `docs/betrieb/launch-pruefliste.md`. Die pro-Tenant-Minutengrenze (Zustand Aktiv und Restminuten) sperrt beide Richtungen, auch Inbound (Quelle des Kontingents: `src/konfiguration/minuten-je-tarif.ts`, Schlüssel `MINUTEN_STARTER`, `MINUTEN_BESTAND_STARTER`, `MINUTEN_PLUS` und `MINUTEN_PRO`). Sie wird in diesem Notfall nie gelockert, umgangen oder per Datenbankeingriff ausgehebelt.

## Symptom

Ein Mandant meldet, dass Anrufe abgewiesen werden, oder die Ausgaben eines Mandanten steigen ungewöhnlich.

## Prüfen

1. Den betroffenen Mandanten und seine Ausgaben im Betreiberbereich ansehen.
2. Prüfen, ob die Ausgaben echten Anrufen entsprechen (Verlauf der Anrufe, Ziele, Häufung auf dieselbe Nummer).
3. Bei Verdacht auf Missbrauch (Toll-Fraud, Schleifen): zuerst `docs/betrieb/notruf-n1.md`.

## Beheben

- Gesperrt durch die Decke und echte Nutzung: Die Sperre bleibt. Eine Änderung der Decke ist eine Entscheidung von Antonio, mit Kunde und Rechnungsgrundlage, nie unter Zeitdruck allein.
- Unerklärliche Ausgaben: `OUTBOUND_FROZEN` setzen, Ursache klären, erst dann lösen.
- Dem Mandanten sagen, warum gesperrt wurde und wann es weitergeht.

## Eskalieren

Über den Alarmweg aus `docs/betrieb/bereitschaft.md` Antonio ansprechen, sobald Ausgaben nicht erklärbar sind oder mehrere Mandanten betroffen sind.
