# Alarm nummernkauf-aufgegeben

Regel: `docs/betrieb/grafana/betriebsregeln.json`, Eintrag `nummernkauf-aufgegeben` (Schwelle und Dauer stehen nur dort). Messgröße: `hermes.number_order.given_up`, gezählt genau einmal, wenn Hermes den Kauf einer Nummer aufgibt (`kaufAufgeben` in `src/store/zustand/nummern.ts`, aufgerufen aus `src/nummern/onboarding.ts`).

## Symptom

Für eine Nummer sind bei Telnyx drei Bestellungen mit derselben Kundenreferenz gescheitert. Hermes bestellt kein viertes Mal: Der Nummernsatz ist `failed` und trägt die Kennzeichnung „Kauf aufgegeben“. Der Kunde sieht „Wir konnten deine Nummer nicht einrichten. Wir kümmern uns darum und melden uns bei dir.“ und bekommt bis zur Klärung keinen weiteren Kauf (Grund `nummernkauf_aufgegeben` am Anstoß).

## Prüfen

1. In den Render-Logs die Zeile `[nummernkauf-aufgegeben] number=<id>` lesen: Sie nennt die Nummer.
2. Bei Telnyx unter „Number Orders“ nach der Kundenreferenz `hermes-<id>` suchen und den Fehlergrund der drei Bestellungen lesen.

## Beheben

Den Grund bei Telnyx klären (etwa Land, Nummerntyp oder Konto). Ein Betreiberweg, der den Kauf danach wieder freigibt, gibt es noch nicht (eigenes Folge-Issue); bis dahin klärt die Bereitschaft den Fall mit dem Kunden. Ein Kunde, dessen Abo endet und der später wieder abschließt, bekommt einen neuen Nummernsatz und kauft neu.

## Eskalieren

Lässt sich der Grund bei Telnyx nicht klären, die Bereitschaft über den Alarmweg aus `docs/betrieb/bereitschaft.md` ansprechen.
