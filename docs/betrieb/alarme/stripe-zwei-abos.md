# Alarm stripe-zwei-abos

Regel: `docs/betrieb/grafana/betriebsregeln.json`, Eintrag `stripe-zwei-abos` (Schwelle und Dauer stehen nur dort). Messgröße: `hermes.stripe.subscription_conflict`, gezählt bei jedem Abgleich (`src/billing/abo-abgleich.ts`), bei dem Stripe für einen Kunden zwei oder mehr laufende Abos liefert.

## Symptom

Ein Kunde hat bei Stripe zwei laufende Abos (Status weder `canceled` noch `incomplete_expired`). Hermes weiß dann nicht, welches gilt, und lässt die Kopie des Kundenzustands unverändert; der Kunde bleibt in dem Zustand, in dem er vorher war.

## Prüfen

1. In den Render-Logs die Zeile `[abo-abgleich] zwei_laufende tenant=… abos=…` lesen: Sie nennt den Mandanten und die Abo-Kennungen.
2. Im Stripe-Dashboard den Kunden des Mandanten öffnen und unter „Abonnements“ die beiden laufenden Abos ansehen.

## Beheben

Das Abo, das nicht gelten soll, in Stripe kündigen. Die nächste Stripe-Meldung oder Rückkehr von der Bezahlseite stellt die Kopie richtig; der Alarm endet, wenn im Fenster kein neuer Konflikt mehr gezählt wird.

## Eskalieren

Lässt sich das zweite Abo nicht klären, die Bereitschaft über den Alarmweg aus `docs/betrieb/bereitschaft.md` ansprechen.
