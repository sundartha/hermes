# RUNBOOK: Stripe Sandbox -> Live (voller Scope)

Ziel: Echtes Geld. Abos (Starter/Business) UND echter Nummernkauf
(ohne Kartenreservierung). Kein Code-Change noetig — der Wechsel ist ein reiner
Konfigurations-Cutover (Stripe-Dashboard + Render-Env).

Hinweis Auszahlung: Stripe zahlt auf das im Stripe-Account hinterlegte **Bankkonto**
aus (Standard: automatisch, rollierend). Render ist nur Hosting und bekommt kein Geld.

---

## 0. Vorbedingungen (einmal pruefen)

- [ ] Stripe-Account ist LIVE-aktiviert (Geschaeftsdaten verifiziert, Bankkonto hinterlegt) — laut Owner: ja.
- [ ] Du bist im Stripe-Dashboard und **oben rechts steht NICHT "Testmodus"** (Toggle aus). Alle folgenden Stripe-Schritte passieren im Live-Modus.
- [ ] Render-Zugriff auf den Service `Hermes` (Env-Vars aendern + Deploy ansehen).

## 1. ENTSCHEIDUNGEN (getroffen 2026-07-03)

| # | Entscheidung | Wert | Begruendung |
|---|---|---|---|
| E1 | **Waehrung** | **eur** | Owner-Wunsch EUR; passt zur internen Kosten-Achse (Budget-Guard/`costEur` rechnen bereits EUR) und zu `PAYMENT_CURRENCY=eur` in `render.yaml`. Der Katalog (`src/begriffe/plans.ts` + Spiegel `apps/web/src/lib/plans.js`) wurde auf `eur` umgestellt (Commit noetig, deployt Gateway UND Static-Site). Preise fuer neue Kaeufe: Starter 799 Cents (7,99 EUR, vorher 9,99 EUR und davor 4,99 EUR), Plus 1499 Cents (14,99 EUR, vorher 19,99 EUR), Pro 2799 Cents (27,99 EUR, vorher 36,99 EUR, davor 19,99 EUR und 9,99 EUR). |
| E2 | **Setup-Gebuehr pro Nummer** | **500** (= 5,00 EUR) | Deckt die Provider-Nummernkosten (~1 USD/Monat) plus Puffer, niedrige Einstiegshuerde, Ganzzahl > 0. Jederzeit per Env aenderbar, kein Code. |

> Voraussetzung fuer den Cutover: der EUR-Katalog-Commit ist gemergt und beide
> Render-Services (Gateway + hermes-web) sind damit deployt — sonst zeigt die
> Seite USD, waehrend Stripe EUR abbucht.

## 2. Stripe Live: Produkte + Preise anlegen

Dashboard -> Produktkatalog -> Produkt anlegen (3x):

| Produkt | Preis | Intervall | Waehrung |
|---|---|---|---|
| Hermes Starter | 7,99 EUR (= 799 Cents) | monatlich (recurring) | EUR (E1) |
| Hermes Plus (intern `plus`) | 14,99 EUR (= 1499 Cents) | monatlich (recurring) | EUR (E1) |
| Hermes Pro (intern `business`) | 27,99 EUR (= 2799 Cents) | monatlich (recurring) | EUR (E1) |

- Betraege MUESSEN zu `PLAN_CATALOG` in `src/begriffe/plans.ts` passen (amountCents 799/1499/2799) — der Katalog liest Stripe nicht, Uebereinstimmung ist Owner-Verantwortung.
- **Steuerverhalten „inklusive“** (`tax_behavior=inclusive`) bei allen drei Preisen und beim einmaligen Preis
  „Einrichtung Rufnummer“ (2,00 EUR). Bei „exklusiv“ kommt die Steuer obendrauf, und Pro kostet
  33,31 EUR statt 27,99 EUR. Einmal gesetzt, laesst sich das Steuerverhalten ueber die API nicht
  mehr aendern
  (https://docs.stripe.com/tax/products-prices-tax-codes-tax-behavior): Ein falscher Preis
  wird durch einen neuen ersetzt.
- Alle drei **`price_...`-IDs notieren** (Live-IDs, nicht die Test-IDs!).

**Check:** Alle drei Preise erscheinen im Live-Produktkatalog als "Wiederkehrend / Monatlich".

## 3. (entfaellt)

Hermes meldet keinen Verbrauch an Stripe; es gibt keine Meter im Stripe-Dashboard anzulegen.

## 4. Stripe Live: Webhook-Endpoint anlegen

Dashboard -> Entwickler -> Webhooks -> Endpoint hinzufuegen (im LIVE-Modus):

- URL: `https://vodafone-agent.onrender.com/webhooks/stripe`
- API-Version des Endpunkts: `2026-05-27.dahlia` (Hermes stellt dieselbe Version im Client fest ein, Quelle: Konstante in `src/billing/stripe.ts`).
- Events (jedes ist nur ein Weckruf: Hermes fragt danach Stripe, was gilt; Quelle: `src/billing/routen/stripe-webhook.ts`):
  - `checkout.session.completed`
  - `customer.subscription.created`
  - `customer.subscription.updated`
  - `customer.subscription.deleted`
  - `customer.subscription.paused`
  - `customer.subscription.resumed`
  - `invoice.paid`
  - `invoice.payment_failed`
  - `invoice.payment_action_required`
- **Was die Antwort heisst:** 2xx heisst „angenommen“, nicht „angewendet“. Hermes speichert die Meldung,
  antwortet und liest den Kunden danach im Hintergrund bei Stripe. Gelingt das nicht, wiederholt Hermes es
  selbst und meldet sich mit dem Alarm aus Abschnitt 13. Ein 503 (`event_not_applied`) heisst: nicht
  gespeichert, Stripe stellt erneut zu.
- Das **Signing-Secret `whsec_...` notieren** (Live-Secret; das Test-Secret ist ein anderes!).

**Check:** Endpoint steht im Live-Modus auf "Aktiv".

## 5. Stripe Live: Secret-Key holen

Dashboard -> Entwickler -> API-Schluessel (Live-Modus) -> `sk_live_...` kopieren.

- **NIEMALS committen, loggen oder in Chat/Tickets einfuegen** (Repo-Regel 4).
- Einziger Bestimmungsort: Render-Dashboard (Schritt 6).
- Rotation spaeter: "Roll key" mit Ablauf-Frist (siehe `PLAN-SECURITY.md`, Abschnitt
  `SECRETS-HYGIENE`).

## 6. Render: Env umstellen

Die Kennungen der drei Tarife und der drei Minutenpakete
(`STRIPE_STARTER_PRICE_ID`, `STRIPE_PLUS_PRICE_ID`, `STRIPE_BUSINESS_PRICE_ID`,
`STRIPE_MINUTES_SMALL_PRICE_ID`, `STRIPE_MINUTES_MEDIUM_PRICE_ID`,
`STRIPE_MINUTES_LARGE_PRICE_ID`) stehen fuer die Produktion in `render.yaml`,
ebenso `PAYMENT_CURRENCY` und `PROVISIONING_ENABLED`. Sie werden nicht von Hand
eingetragen, sondern nach `docs/RUNBOOK-LAB-LIVE.md`, "Einen Wert der Produktion
aendern", geaendert. Eine Tarif-Variable nimmt mehrere Kennungen (Abschnitt 14).

Von Hand bleiben diese Werte: Render-Dashboard -> Service `Hermes` ->
Environment. ALLE in einem Rutsch setzen, dann EIN Deploy (sonst Boot-Refusal
wegen halber Konfiguration):

| Env-Var | Wert |
|---|---|
| `STRIPE_SECRET_KEY` | `sk_live_...` (Schritt 5) |
| `STRIPE_PUBLISHABLE_KEY` | `pk_live_...` (Stripe-Dashboard, Entwickler, API-Schlüssel); ohne ihn antwortet der Kauf auf unserer Seite mit 503, mit einem unpassenden Wert startet der Server nicht. Vor Live einmal im Testmodus eine Sitzung mit `ui_mode=elements` kaufen und prüfen: Nimmt Stripe alle Felder an (`locale`, `billing_address_collection`, `tax_id_collection`, `allow_promotion_codes`)? Berechnet es bei Name und Land die Steuer für Deutschland? Bleibt nach abgelehnter Karte ein Abo `incomplete` zurück (das würde einen neuen Versuch sperren)? Nimmt Stripe Metadaten an einer abgeschlossenen Sitzung an (sonst kommt der Alarm aus Abschnitt 13 mehrfach)? Lehnt Stripe die Liste der Sitzungen für einen gelöschten Kunden ab (dann bekämen seine Meldungen dauerhaft 503)? Kommt der Name aus `updateIndividualName` in `customer_details.individual_name` und auf der Rechnung an? Behält ein vorhandener Kunde bei Stripe seinen Namen, wenn die Karte auf jemand anderen läuft? Erhebt das Stripe-Feld bei `billing_address_collection=auto` das Land für jede Zahlungsart, auch für PayPal und Klarna? Hermes übernimmt dieses Land (`customer.address.country`) beim ersten Abgleich eines neuen Abos eines Kunden ohne Nummer als Land des Kunden; fehlt es, bleibt das bisherige. Bleibt die Browserkonsole ohne Verstoß gegen die Inhaltsrichtlinie, auch bei PayPal, Klarna und Bankfreigabe (`https://maps.googleapis.com` ist nicht erlaubt, weil wir kein Adressfeld zeigen)? Lädt das Stripe-Feld unsere Schrift? Nimmt Stripe `confirm({ email })` bei einem vorhandenen Kunden mit hinterlegter E-Mail an? Außerdem ohne Konto die Bezahlseite in zwei Tabs öffnen und im ersten kaufen (seine Sitzung hat der zweite beendet): Kommt dort eine neue Sitzung mit neuem Zahlungsfeld? |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` (Schritt 4, Live!) |
| `STRIPE_NUMBER_SETUP_PRICE_ID` | `price_...` einmaliger Preis „Einrichtung Rufnummer“ (Schritt 2, Live!) |
| `STRIPE_API_BASE` | bleibt `https://api.stripe.com` |

Boot-Gates (assertConfig verweigert sonst den Start — gewollt, fail-closed):
Zahlung ist immer eingeschaltet; die Pflichtwerte stehen in
`src/konfiguration/pruefungen-start.ts`.

**Check:** Deploy wird gruen; `curl https://vodafone-agent.onrender.com/healthz` -> 200.
Im Render-Log KEINE `[Konfiguration]`/Boot-Refusal-Zeilen zu Payment.

## 7. Live-Smoke (echtes Geld, eigene Karte)

> Es gibt im Live-Modus keine Testkarten. Smoke = ein echter Durchlauf mit der
> eigenen Karte, danach Storno/Refund. Ablauf wie der Test-Mode-Smoke in Schritt 7,
> nur eben live.

1. Als neuer Kunde `/app/bezahlen?tarif=starter` oeffnen: Das Zahlungsfeld erscheint auf unserer Seite.
2. Starter mit der eigenen Karte kaufen. Erwartung: Abbuchung ueber den Live-Price, danach `/app?sub=ok`, Tenant-Plan aktiv.
3. Stripe-Dashboard -> Webhook-Endpoint -> Ereignisse: `customer.subscription.created` mit **HTTP 2xx** zugestellt (nicht "Fehlgeschlagen"). Ein 4xx heisst fast immer: Test-`whsec` statt Live-`whsec` in Render. Ob die Meldung wirkte, zeigt nicht diese Liste, sondern der aktive Plan aus Punkt 2.
4. Nummern-Onboarding: Hermes reserviert und bucht nichts ueber PaymentIntents; die Nummer wird nach aktivem Abo gekauft.
5. Nummer existiert real beim Provider (Telnyx-Portal) — echter Kauf, echte Kosten.
6. (entfaellt: Hermes meldet keinen Verbrauch an Stripe.)
7. Aufraeumen: Test-Abo im Stripe-Dashboard kuendigen, Zahlung(en) refunden, ggf. Nummer wieder freigeben.

## 8. Rollback

Die Zahlung selbst laesst sich nicht abschalten. Not-Aus in Render -> Deploy:
`PROVISIONING_ENABLED=false` (kein Nummernkauf) und
bei Bedarf `OUTBOUND_FROZEN=true` (keine ausgehenden Anrufe).
Keys/Preise/Webhook bleiben stehen. Abos in Stripe laufen weiter.

## 9. Bekannte Risiken (Pre-Mortem, bewusst akzeptiert oder offen)

1. **Echte Nummernkaeufe:** `PROVISIONING_ENABLED=true` kauft echte Nummern
   (gedeckelt je Kunde durch `MAX_NUMBERS_PER_TENANT` + Auth + Gates, Not-Aus ist
   `PROVISIONING_ENABLED=false`). Kosten laufen beim Provider auf.
2. **Falsches whsec:** Webhook ist fail-closed — mit Test-Secret werden ALLE
   Live-Events abgelehnt, Abos aktivieren nie. Symptom: 4xx in der
   Webhook-Zustellliste (Schritt 7.3).
3. **Preis-Drift:** Der Preis-Waechter (`src/billing/price-drift-watch.ts`)
   vergleicht den verkauften Stripe-Preis je Tarif (die erste Kennung) mit
   `PLAN_CATALOG` und meldet eine Abweichung. Er behebt sie nicht: Einen Preis
   nur nach Abschnitt 14 aendern.

## 10. (entfaellt)

## 11. „Dein Abo“ (Tarif, Karte, Rechnungen, Kündigung)

Abo, Kündigung und Zahlungsmittel verwaltet der Kunde im Abo-Fenster auf `/app` (`#abo`, `#kuendigen`).
Ins Stripe-Kundenportal führt aus Hermes kein Weg mehr. Kündigen und Zurücknehmen kann Hermes selbst
(`POST /api/self-service/billing/subscription/cancel` und `/resume`,
`src/billing/abo-auftrag.ts`), den Betrag für den Wechsel in einen höheren Tarif anzeigen
(`GET /api/self-service/billing/subscription/upgrade-preview?plan=plus|business`,
`src/billing/wechselvorschau.ts`), sofort in ihn wechseln
(`POST /api/self-service/billing/subscription/upgrade`), einen noch unbezahlten Wechsel
abbrechen (`POST /api/self-service/billing/subscription/abort-upgrade`, storniert
die Wechselrechnung und merkt nie einen kleineren Tarif vor) und einen kleineren Tarif zum
Periodenende vormerken (`POST /api/self-service/billing/subscription/downgrade`, Zeitplan in
`src/billing/herabstufung-vormerken.ts`). Welcher Tarif höher ist, sagt die Reihenfolge im
Katalog: Starter, Plus, Pro. Den Zieltarif nennt das Feld `plan` im Körper. Fehlt es, gilt
wie vor dem Tarif Plus `business` beim Wechsel nach oben und `starter` beim Wechsel nach
unten. Ist ein kleinerer Tarif vorgemerkt, antwortet `/upgrade` für einen anderen Tarif als
den laufenden mit 409 `upgrade_not_possible`: Der Kunde bleibt erst bei seinem Tarif und
wechselt dann. Das Vormerken hebt eine Kündigung nur auf, wenn der Körper
`liftsCancellation: true` enthält, sonst antwortet Hermes 409 `cancellation_pending`.
Beim laufenden Tarif bleiben (`POST /api/self-service/billing/subscription/keep-pro`, `plan`
nennt ihn, ohne Angabe `business`) löst nur den vorgemerkten kleineren Tarif, bucht nie ab
und lässt eine Kündigung stehen. Auch das Zahlungsmittel kann Hermes selbst wechseln (`POST /api/self-service/billing/payment-method` und `/payment-method/confirm`,
`src/billing/zahlungsmittel-wechsel.ts`): Stripe richtet es per SetupIntent ein, Hermes
setzt es am Abo und schreibt einen Zeitplan mit vorgemerktem kleineren Tarif neu. Ein offener
Wechsel in einen höheren Tarif wird dabei storniert. Ist die Zahlung des Abos offen, bezahlt Hermes
dessen offene Rechnungen sofort mit dem neuen Mittel (älteste zuerst, bis zum ersten
Misserfolg), sonst wird nichts abgebucht. `/payment-method/confirm` nennt in
`announcedCents`, welchen Betrag der Kunde vor dem Klick gesehen hat (fehlt er, gilt 0).
Ist mehr fällig, antwortet Hermes 409 `amount_not_announced` und ändert bei Stripe nichts. Der Auftrag
`/upgrade` hebt eine Kündigung auf, bei einem höheren Tarif erst nach der Zahlung. Nennt er den
laufenden Tarif, hebt er dazu eine Vormerkung auf und bucht nichts ab. Auch er hebt eine Kündigung nur mit `liftsCancellation: true` auf, sonst antwortet
Hermes 409 `cancellation_pending` und ändert bei Stripe nichts. Kommt derselbe Auftrag
(gleiches `prorationDate`) noch einmal und der Zieltarif läuft schon, hebt er nur die Kündigung auf,
die schon beim ersten Mal stand. Den Stand liest Hermes aus Stripe ab (`src/billing/abo-abgleich.ts`).

**Der Wechsel in einen höheren Tarif beginnt einen neuen Abrechnungsmonat.** Der Kunde zahlt den vollen
Monatspreis, hat sofort alle Minuten des neuen Tarifs, und abgezogen wird, was vom laufenden Monat übrig
ist: der Preis, den er dafür bezahlt hat, mal dem kleineren Anteil aus übriger Zeit und übrigen
Tarifminuten (`src/billing/wechselgutschrift.ts`). Der kleinere Anteil zählt, weil sonst jemand alle
Minuten verbrauchen und trotzdem fast den ganzen Preis zurückbekommen könnte. War der Monat durch einen
Gutschein kostenlos oder sind alle Minuten verbraucht, wird nichts abgezogen. Stripe rechnet keine
eigenen Teilbeträge aus (`proration_behavior=none`, `billing_cycle_anchor=now`), der Abzug steht als
eigene Zeile „inklusive Steuer“ auf der Rechnung.

Die Vorschau nennt den Abzug in `creditCents`, der Auftrag schickt ihn zurück. Rechnet Hermes beim Klick
einen anderen Abzug aus, zum Beispiel nach einem Anruf dazwischen, antwortet er 409 `preview_expired`,
bucht nichts ab, und die Seite zeigt das neue Angebot. Scheitert die Zahlung, laufen der alte Tarif, sein
Monat und seine Minuten weiter. Grenzen:
- Solange die Rechnung für den laufenden Monat noch nicht bezahlt ist, bei einer Verlängerung etwa eine
  Stunde lang, antwortet Hermes 409 `upgrade_not_possible`.
- Solange ein Gespräch läuft, antwortet Hermes 409 `call_in_progress`. Ein Gespräch zählt in dem Monat, in
  dem abgehoben wurde, sein Rest wäre nach dem Wechsel sonst frei.
- Ein Abo mit einem festen Enddatum, das in den neuen Monat fällt, bekommt keine Vorschau (502).

Das Kundenportal in den Stripe-Einstellungen schaltet Antonio ab, aber erst, wenn der
Stand ohne Portal-Endpunkt (#8690) live ist: Der alte Stand braucht es noch. Prüfschritt:
`OPENAI_TOKEN_GESETZT=ja STARTSEITE_UMGELEITET=ja scripts/probe-auth.sh` gegen die Produktion meldet für den Endpunkt `404`.

Ein eingeschränkter Stripe-Schlüssel braucht für die eigenen Endpunkte Rechte auf
Abos, Zeitpläne, Rechnungen, SetupIntents und PaymentIntents.

Vor dem Live-Gang im Testmodus prüfen, am echten Stripe ist das noch nicht belegt:
Kündigen und Zurücknehmen bei angehängtem Zeitplan, Kündigen bei offener
Wechselzahlung samt Storno der Wechselrechnung, Wechsel zu Pro bei vorgemerkter
Kündigung (auch zu festem Datum) und bei vorgemerktem Starter: Danach steht bei
Stripe weder das eine noch das andere.

Pflichtprüfung zum Wechsel auf Starter: Im Testmodus Pro mit Karte, Steuer und
Rabatt umstellen und die Testuhr über das Periodenende stellen. Danach gilt
Starter, die Rechnung läuft über dieselbe Karte, weist Steuer aus und enthält den
Rabatt, und es gab keine Teilbeträge. Einmal mit vorher vorgemerkter Kündigung:
Sie ist nach dem Auftrag weg. Einmal mit einem mehrmonatigen Gutschein und einem
Zeitplan aus dem alten Stripe-Kundenportal: Der Gutschein beginnt nicht neu. Außerdem bei Kündigung
mit angehängtem Zeitplan prüfen, ob das Lösen des Zeitplans die Kündigung mit
entfernt.

Pflichtprüfung zum Wechsel des Zahlungsmittels: Im Testmodus bei vorgemerktem
Starter eine neue Karte hinterlegen und die Testuhr über das Periodenende stellen: Die
Starter-Rechnung läuft über die neue Karte.

Pflichtprüfung zum Bezahlen offener Rechnungen: Im Testmodus ein Abo auf Zahlung offen
bringen und nacheinander eine Karte mit Ablehnung (`402`, Rechnung bleibt offen), mit
Bankfreigabe und eine funktionierende hinterlegen. Danach ist das Abo aktiv. iDEAL,
Bancontact und ähnliche entweder prüfen oder im Dashboard auslassen: Stripe legt für
spätere Abbuchungen vermutlich eine eigene SEPA-Lastschrift an, Hermes nimmt aber das
Mittel der Einrichtung. Außerdem die Karte wechseln, während eine Wechselzahlung läuft,
diese scheitern lassen und prüfen, ob Stripe die Rechnung mit der neuen Karte erneut
versucht.

Pflichtprüfung zum Wechsel in einen höheren Tarif: Im Testmodus Vorschau abrufen und wechseln.
Der abgebuchte Betrag muss gleich dem angezeigten sein. Kommt schon bei der
Vorschau `502`, nicht live gehen. Danach beginnt der Monat bei Stripe und in Hermes heute, und die
Rechnung hat genau zwei Zeilen: den vollen Monat und den Abzug, beide mit 19 % enthaltener Steuer. Je
einmal mit einem Abo im Abrechnungsmodus `classic` und `flexible`, mit einem Gutschein, mit einer
Kündigung zum Periodenende, mit einer Kündigung zu festem Datum und mit angehängtem Zeitplan prüfen. Außerdem mit den Testkarten für Ablehnung
(`402`, keine offene Rechnung bleibt) und Bankfreigabe wechseln, und zwei
Wechselaufträge mit verschiedenen Zeitpunkten schicken: Es darf nur eine
Zahlung entstehen.

Pflichtprüfung zur Bezahlseite (`/app/bezahlen`): Die Tests nutzen eine Attrappe des
Zahlungsfelds, deshalb im Testmodus am echten Feld von Stripe prüfen:
- Beim Betreten und Verlassen des Zahlungsfelds gehen am Rechner der Flügel und die Sätze
  des Telefonats mit. Sonst meldet Stripe `focus` und `blur` anders als die Attrappe.
- Das Zahlungsfeld lässt sich in der rollenden rechten Spalte gut bedienen, auch auf einem
  iPad im Querformat.
- Beim Wechsel zu Pro und beim Begleichen einer offenen Rechnung mit Bankfreigabe bleibt
  unsere Seite offen. Verlässt die Freigabe sie, fehlt nach der Rückkehr der zweite
  Auftrag an Hermes.

Einstellung zur Nichtzahlung: Antonio setzt sie im Stripe-Dashboard, zuerst im
Testmodus, danach im Live-Konto. Unter Revenue Recovery (Retries, „Subscription
status“) das Abo nach gescheiterten Zahlungsversuchen nach 3 Tagen kündigen lassen.
Prüfschritt: Im Testmodus mit einer Testuhr oder Karte `4000 0000 0000 0341` prüfen,
dass Stripe das Abo nach den Versuchen auf `canceled` setzt; Hermes gibt dann die
Nummer frei, das Login bleibt.

## 12. Stripe Tax

Der Abo-Checkout laesst Stripe die Umsatzsteuer berechnen
(`src/billing/stripe.ts#createSubscriptionCheckoutSession`, `automatic_tax`).
Die Tarifpreise (Quelle: `src/begriffe/plans.ts`) sind Endpreise, die Steuer ist
darin enthalten. Ein Merge erreicht nur Staging. **Vor dem ersten Produktions-Deploy,
der diesen Stand enthaelt**, auch wenn der Deploy einen anderen Anlass hat, ist
alles abgehakt:

- [ ] **Stripe Tax im Live-Konto vollstaendig eingerichtet:** Hauptsitzadresse,
  Steuereinstellungen aktiv, Registrierung Deutschland. Vollstaendige
  Einstellungen sind Voraussetzung (https://docs.stripe.com/tax/checkout); sonst
  ist damit zu rechnen, dass Stripe die Sitzung ablehnt und keine neue Buchung
  durchkommt. Ohne Registrierung am Ort des Kunden berechnet Stripe null Steuer
  (https://docs.stripe.com/tax/set-up).
- [ ] **Steuerverhalten "inklusive"** fuer Starter, Plus, Pro und die
  Einrichtungsposition, am Preis oder als Standard. Bei "exklusiv" kaeme die
  Steuer obendrauf, und Pro kostete 33,31 EUR statt 27,99 EUR.
- [ ] **Eigene Steuernummer bei Stripe hinterlegt:** Einstellungen, Rechnungen, Abschnitt
  "Invoice tax information": Steuernummer (`de_stn`) oder USt-IdNr. (`eu_vat`)
  der UG eintragen und als Standard setzen, keine private Nummer. Erst dann steht
  sie auf den Rechnungen, und fertige Rechnungen lassen sich nicht nachtragen
  (https://docs.stripe.com/invoicing/taxes/account-tax-ids). Die Steuer selbst
  berechnet Stripe wegen der Registrierung Deutschland im ersten Punkt; die setzt die
  Anmeldung beim Finanzamt voraus.
- [ ] **AGB und Preisangaben auf der Website** nennen dieselben Betraege als
  Endpreise (`apps/web/src/data/legal/terms.de.json`, `terms.en.json`,
  `apps/web/src/lib/plans.js`); gegenueber Verbrauchern ist der Gesamtpreis mit
  Steuer zu nennen.
- [ ] **Probe im Testmodus:** Eine Buchung Pro fuer eine deutsche Adresse zeigt
  fuer den Tarif 27,99 EUR, die Steuer ist darin enthalten. Die einmalige
  Einrichtungsposition erhoeht die erste Gesamtsumme um ihren Endpreis.

Fuer Staging gelten die ersten beiden Punkte im Testmodus des Stripe-Kontos; bis
dahin koennen Probebuchungen dort scheitern.

## 13. Alarm „bezahlter Kauf ohne Konto“

Jemand hat ohne Anmeldung bezahlt, und es gibt dazu kein Konto. Der Alarm nennt
Ursache, Stripe-Kunde (`cus_…`), Abo (`sub_…`) und, falls vorhanden, den
betroffenen Mandanten. Die E-Mail steht beim Kunden im Stripe-Dashboard. Je
Kunde und Ursache kommt ein Alarm; den Vermerk `alarm_<ursache>` trägt die
Checkout-Sitzung in ihren Metadaten.

Hermes holt den Kunden von selbst nach, spätestens rund 17 Minuten nach dem Beheben. Im Dashboard ist
nichts erneut zu senden: Die Meldung ist gespeichert, auch wenn Stripe sie als zugestellt zeigt.
Nur bei `konto_vergeben` versucht Hermes es nicht erneut.

### `konto_vergeben`

Die E-Mail oder der Mandant gehört schon jemand anderem. Es entsteht kein Konto,
auch nicht durch Wiederholen. Mit dem Käufer klären, ob er das bestehende Konto
meint. Dann in Stripe das neue Abo kündigen und die Zahlung erstatten.

### `abo_unklar`

Stripe zeigt zu dem Kunden kein Abo, mehrere laufende Abos oder einen Preis, der
zu keinem Tarif gehört. Bei einem unbekannten Preis die fehlende Kennung in
`STRIPE_STARTER_PRICE_ID`, `STRIPE_PLUS_PRICE_ID` oder `STRIPE_BUSINESS_PRICE_ID` in `render.yaml` hinten
ergänzen, nicht die vorhandene ersetzen (Abschnitt 14), und nach `docs/RUNBOOK-LAB-LIVE.md`, „Einen Wert der
Produktion aendern“, ausliefern. Bei mehreren Abos die überzähligen
kündigen und erstatten.

### `konto_gescheitert`

WorkOS, Stripe oder die Datenbank hat nicht mitgemacht. Im Log nach dem
Stripe-Kunden suchen, die Störung beheben (bei WorkOS auch
`WORKOS_MANAGEMENT_API_KEY` und sein Schreibrecht prüfen).

### „Stripe-Kunden nach mindestens 5 Versuchen nicht abgeglichen“

Hermes hat eine Meldung von Stripe vermerkt, kann den Stand des Kunden aber nicht lesen oder
anwenden. Der Alarm (`[stripe-offen]`) nennt die Anzahl der Kunden und eine Kundennummer als
Beispiel. Er kommt je Kunde einmal bis zum nächsten Erfolg. Hermes versucht es weiter, höchstens
alle 15 Minuten und ohne Ende.

1. Viele Kunden auf einmal: Meist ist Stripe, WorkOS oder die Datenbank gestört. Statusseiten und
   `STRIPE_SECRET_KEY` prüfen. Danach holt Hermes alle von selbst nach.
2. Einzelner Kunde: Im Log nach der Kundennummer suchen. Der Grund steht hinter
   `Kunde nicht abgeglichen`.
3. Alle offenen Kunden zeigt
   `SELECT kunde, gemeldet_am, versuche, naechster_versuch_am FROM stripe_kunde_abgleich WHERE gelesen_am IS NULL OR gelesen_am < gemeldet_am`.

## 14. Preis eines Tarifs ändern

Ein Preis bei Stripe lässt sich nicht ändern, ein neuer Betrag ist ein neuer Preis mit
neuer Kennung. `STRIPE_STARTER_PRICE_ID`, `STRIPE_PLUS_PRICE_ID` und `STRIPE_BUSINESS_PRICE_ID` nehmen deshalb
mehrere Kennungen, durch Komma getrennt: Die erste wird verkauft, alle werden als dieser
Tarif erkannt. Bestehende Abos behalten ihren Preis.

1. Bei Stripe am selben Produkt einen neuen Preis anlegen: monatlich, EUR,
   Steuerverhalten „inklusive“. Der Betrag ist der Endpreis, so steht es in den AGB; bei
   „exklusiv“ käme die Steuer obendrauf. Die Kennung notieren.
2. In einem Pull Request beides ändern: in `render.yaml` die neue Kennung vor die alte setzen
   (`price_neu,price_alt`), die Minuten nach der Regel unten anpassen und den neuen Betrag
   eintragen. Der Betrag steht in
   `src/begriffe/plans.ts`, `apps/web/src/lib/plans.js` und in den AGB
   (`apps/web/src/data/legal/terms.de.json` und `terms.en.json`), die auch als PDF an der
   Vertragsmail hängen.
3. Nach dem Merge `Hermes` ausliefern (`docs/RUNBOOK-LAB-LIVE.md`, „Einen Wert der Produktion
   aendern“), direkt danach die Website `hermes-web` (ebenda, „Website live“).

Staging baut nach dem Merge von selbst und hat eigene Kennungen, die nur bei Render stehen. Deshalb
schon vor dem Merge im Testmodus einen neuen Preis wie in Schritt 1 anlegen und seine Kennung im
Render-Dashboard beim Dienst `hermes-staging` vor die alte setzen (`price_neu,price_alt`). Nur
speichern, nicht ausliefern.

**Minuten bei jeder Änderung der Preisliste** (neuer Preis, zurück zum alten Betrag, Preis streichen):
`MINUTEN_STARTER`, `MINUTEN_PLUS` und `MINUTEN_PRO` stehen in derselben Reihenfolge wie die Preise des
Tarifs. Der erste Wert gehört zum verkauften Preis, der letzte gilt auch für alle weiteren Preise.

- Eine einzelne Zahl gilt für alle Preise. Sollen alle weiter dieselben Minuten haben, ist nichts zu tun.
- Sonst zuerst so viele Minuten ausschreiben, wie es Preise gibt: `100,120` wird bei vier Preisen zu
  `100,120,120,120`.
- Dann Preis und Minuten immer zusammen einfügen, verschieben oder streichen. Sonst rutschen
  Bestandskunden auf die Minuten eines anderen Preises.
- Der letzte Wert gilt auch für Abos, deren Preis Hermes nicht kennt. Wäre er danach kleiner als vorher,
  den bisherigen letzten Wert zusätzlich anhängen: `25,30` wird beim Zurück zum alten Betrag zu
  `30,25,30`.

**Check:** `/app/bezahlen` und die AGB auf Deutsch und Englisch nennen den neuen Betrag,
Stripe zeigt beim Kauf für den Tarif genau diesen Betrag ohne Steuer obendrauf, und
„Dein Abo“ zeigt bei einem bestehenden Abo weiter den alten Betrag. Der Preis-Wächter
läuft höchstens einmal am Tag: Sein Ergebnis zählt erst, wenn nach dem Ausliefern die
Logzeile `[price-drift] … abweichungen=0 unbekannt=0` erscheint. AGB und Steuer prüft er
nicht.

Danach gilt:

- **Die alte Kennung bleibt in der Liste**, solange ein Abo darauf läuft oder ein
  vorgemerkter Wechsel sie im Zeitplan eines Abos nennt. Sonst erkennt Hermes den Tarif
  nicht mehr, und „Dein Abo“ antwortet mit `subscription_unclear`.
- **Der alte Preis bleibt bei Stripe aktiv.** Der Wechsel in einen kleineren Tarif schreibt ihn in den
  Zeitplan des Abos. Ob Stripe dort einen archivierten Preis annimmt, ist nicht geprüft.
- **Zurück zum alten Betrag:** Ein Pull Request mit dem alten Betrag und in `render.yaml` der alten
  Kennung vorn (`price_alt,price_neu`), die Minuten nach der Regel oben, ausgeliefert wie in Schritt 3. Kein bloßer `git revert`: Er
  würde die neue Kennung entfernen. So zahlen Käufer den angezeigten Betrag, und Abos auf dem
  neuen Preis werden weiter erkannt.
- **Schneller Rollback im Notfall:** Der Workflow `notfall` und der Knopf „Rollback“ bei
  Render nehmen die Umgebungswerte des Ziel-Deploys, eine vorher gespeicherte Liste wirkt
  dort nicht. Nach einem Rollback auf einen Deploy vor der Preisänderung kennt Hermes die
  neue Kennung nicht: Abos auf dem neuen Preis gelten als unklar, bis der Weg darüber
  gegangen ist.
- **Stand vor #9730:** Der kennt keine Liste. Beim schnellen Rollback gilt der damalige
  Wert, es ist nichts zu setzen. Vor einem „Manual Deploy“ muss im Render-Dashboard je
  Tarif genau eine Kennung gespeichert sein, die mit dem Betrag dieses Standes. Das ist ein
  Notbehelf: Der nächste Sync überschreibt sie mit der Liste aus `render.yaml`. Abos auf dem anderen Preis
  gelten auf beiden Wegen als unklar.

## 15. Tarif Plus einführen und die Preise vom 28.12.2026 ausliefern

Dieser Abschnitt beschreibt die Preise vom 28.12.2026. Für neue Käufe gelten die Preise aus Abschnitt 17.

Drei Tarife: Starter 9,99 EUR mit 25, Plus 19,99 EUR mit 60 und Pro 36,99 EUR mit 120 Minuten im
Monat, alle inklusive Steuer. Ohne `STRIPE_PLUS_PRICE_ID` und `MINUTEN_PLUS`
startet der Dienst nicht. Erst im Testmodus und beim Dienst
`hermes-staging`, **bevor** der Stand gemergt wird, dann im Live-Modus und beim Dienst `Hermes`,
bevor er ausgeliefert wird:

1. Bei Stripe das Produkt „Plus“ mit dem Preis 19,99 EUR anlegen, dazu am Produkt „Starter“ den
   Preis 9,99 EUR und am Produkt „Pro“ den Preis 36,99 EUR: monatlich, EUR, Steuerverhalten
   „inklusive“ (`tax_behavior=inclusive`). Bei „exklusiv“ zahlt der Kunde für Pro 44,02 EUR. Vor dem
   Live-Modus ist auch Abschnitt 12 abgehakt, samt eigener Steuernummer.
2. Für `Hermes` stehen die Preise und die `MINUTEN_*` in `render.yaml`, dort ist nichts von Hand
   einzutragen. Nur bei `hermes-staging` im Render-Dashboard `STRIPE_PLUS_PRICE_ID` mit der Kennung
   von Plus anlegen und die neuen Kennungen in `STRIPE_STARTER_PRICE_ID` und
   `STRIPE_BUSINESS_PRICE_ID` vor die alten setzen (Abschnitt 14).
   Dazu `MINUTEN_STARTER` auf `25,30` und `MINUTEN_PLUS` auf `60`.
   Alles zusammen und nur speichern, nicht ausliefern: Steht in `STRIPE_STARTER_PRICE_ID` noch der
   alte Preis vorn, gelten `25` Minuten auch für Bestandskunden.
3. Den Stand ausliefern, erst `Hermes` (`docs/RUNBOOK-LAB-LIVE.md`, „Einen Wert der Produktion
   aendern“, beim ersten Mal „Blueprint einmal verbinden“), gleich danach `hermes-web`. Eine neue Website an einem
   alten Server schickt Aufträge zum Tarifwechsel, die er nicht kennt.

**Reihenfolge in der Produktion:** Erst den Blueprint freigeben, dann ausliefern: „Manual Deploy“ nimmt die
bei Render gespeicherten Werte, nicht die aus `render.yaml`. Danach muss `/intern/status` für
`MINUTEN_STARTER` `[25,30]` melden. Steht dort `[25]`, haben Kunden zu 4,99 EUR zu wenig Minuten: den Wert
freigeben und neu ausliefern. `MINUTEN_BESTAND_STARTER` kann bei Render stehen bleiben, der Code liest sie
nicht mehr.

**Bestandskunden im Tarif Starter behalten 30 Minuten:** In `MINUTEN_STARTER` = `25,30` gehört `25` zum
ersten Preis aus `STRIPE_STARTER_PRICE_ID` (9,99 EUR) und `30` zum zweiten (4,99 EUR). `30` gilt auch für
Abos, deren Preis Hermes noch nicht von Stripe gelesen hat. Wer in einen anderen Tarif und später zurück zu
Starter wechselt, zahlt den neuen Preis und hat 25 Minuten. Für einen weiteren Preis gilt die Regel in
Abschnitt 14.

**Der alte Pro-Preis von 19,99 EUR ist nicht der Preis von Plus:** Beide kosten gleich viel, Hermes
unterscheidet sie an der Kennung. Plus braucht einen eigenen Preis am Produkt „Plus“, die Kennung des
alten Pro-Preises bleibt in `STRIPE_BUSINESS_PRICE_ID`.

**Check:** wie in Abschnitt 14, dazu im Testmodus einmal von Starter zu Plus, von Plus zu Pro und
von Pro zu Plus wechseln. Beim Wechsel nach oben ist der abgebuchte Betrag der angezeigte,
und der neue Monat beginnt sofort (Pflichtprüfung in Abschnitt 11).

**Rollback:** Ein Stand ohne Plus kennt den Tarif nicht. Abos auf Plus gelten dort als unklar, und
diese Kunden können nicht telefonieren. Sobald jemand Plus gekauft hat, deshalb nach vorn
reparieren statt zurückzugehen.

Ein früherer Stand kennt in `MINUTEN_STARTER` keine Liste und startet mit `25,30` nicht. Der Knopf
„Rollback“ nimmt die alten Werte selbst mit. Vor einem „Manual Deploy“ eines früheren Commits im
Render-Dashboard setzen:

- Kennt er `MINUTEN_BESTAND_STARTER`: `MINUTEN_STARTER` auf `25` und `MINUTEN_BESTAND_STARTER` auf `30`.
- Kennt er sie nicht: `MINUTEN_STARTER` auf `30`, sonst haben Bestandskunden nur 25 Minuten.

Das ist ein Notbehelf: Der nächste Sync stellt den Wert aus `render.yaml` wieder her.

## 16. Minutenpakete verkaufen

Kunden mit laufendem Abo buchen im Dashboard Minuten dazu: 10 für 5,99 €, 30 für 12,99 €,
60 für 22,99 €, je einmalig. Die Minuten gelten bis zum Ende des laufenden Abrechnungszeitraums.
Beginnt durch einen Tarifwechsel vorher ein neuer Zeitraum, geht der unverbrauchte Rest mit und gilt
bis zu dessen Ende. Als verbraucht zählen zuerst die Minuten des Tarifs, dann die gekauften.

Einschalten, in dieser Reihenfolge:

1. Bei Stripe je Paket ein Preis: einmalig, EUR, Steuerverhalten „Inklusive“. Weicht der Betrag vom
   Katalog in `src/begriffe/minuten-pakete.ts` ab, bricht der Kauf mit `price_mismatch` ab, bevor
   etwas abgebucht wird, und im Log steht `[minutenpaket] Preis bei Stripe weicht vom Katalog ab`.
2. Die AGB nennen die Pakete, und die Bestätigungsmail für `minutenpaket` ist ausgeliefert.
3. Alle drei Kennungen setzen (`STRIPE_MINUTES_SMALL_PRICE_ID`, `STRIPE_MINUTES_MEDIUM_PRICE_ID`,
   `STRIPE_MINUTES_LARGE_PRICE_ID`). Für die Produktion stehen sie in `render.yaml` und gelten mit dem
   nächsten Ausliefern nach `docs/RUNBOOK-LAB-LIVE.md`, „Einen Wert der Produktion aendern“; bei
   `hermes-staging` von Hand im Render-Dashboard. Fehlt einer, liefert `/api/self-service/state` für
   `minutePacks` den Wert `null`, und im Dashboard gibt es keinen Knopf.

Ausschalten: in der Produktion einen der drei Einträge in `render.yaml` streichen, nach dem Merge auch im
Render-Dashboard löschen und ausliefern. Das Streichen allein löscht ihn bei Render nicht. Schon bezahlte Pakete gelten weiter.

Bezahlt wird eine eigene Stripe-Rechnung mit dem Zahlungsmittel des Abos. Gutgeschrieben wird genau
einmal je Rechnung: sofort nach dem Kauf, sonst über den Webhook oder den stündlichen Abgleich. Der
bricht auch Rechnungen ab, deren Freigabe bei der Bank liegen geblieben ist.

Zahlungsarten wie Klarna, die den Kunden weiterleiten können, verlangen eine Rückkehradresse. Stripe nimmt
sie weder beim Bezahlen einer Rechnung noch beim Tarifwechsel an; die Zahlung bleibt dann auf
`requires_confirmation` stehen. Hermes bestätigt sie deshalb in einem zweiten Schritt und nennt dabei den
Kundenbereich als Rückkehradresse (`zahlungAbschliessen` in `src/billing/rechnung-bezahlen.ts`). Das gilt für
Minutenpakete, Tarifwechsel und offene Rechnungen.

Widerruft ein Kunde ein Paket, erstattet es ein Mensch im Stripe-Dashboard; einen Knopf dafür gibt es
noch nicht. Die Minuten nimmt Hermes nach einer Erstattung nicht von selbst zurück.

## 17. Preise vom 29.12.2026 ausliefern

Neue Kunden zahlen weniger und bekommen weniger Minuten. Bestandskunden behalten Preis und Minuten. Alle
Beträge sind monatlich und inklusive Steuer. Der n-te Minutenwert gehört zum n-ten Preis (Abschnitt 14):

| Tarif | Preis | Kennung in `render.yaml` | Minuten |
|---|---|---|---|
| Starter | **7,99 EUR** | `price_1Us70F3d0y9L6EpqSb2QtE7I` | 20 |
| Starter | 9,99 EUR | `price_1Urn6V3d0y9L6EpqSleXgzfj` | 25 |
| Starter | 4,99 EUR | `price_1Tp38O3d0y9L6EpqUOs7TCVI` | 30 |
| Plus | **14,99 EUR** | `price_1Us7253d0y9L6EpqLeJ7umWl` | 50 |
| Plus | 19,99 EUR | `price_1Urn5d3d0y9L6EpqNuoD3ELq` | 60 |
| Pro | **27,99 EUR** | `price_1Us70c3d0y9L6EpqQQltSg1z` | 100 |
| Pro | 36,99 EUR | `price_1Urn743d0y9L6Epqn6jzHmtl` | 120 |
| Pro | 19,99 EUR | `price_1UrZnh3d0y9L6EpqWihNmws0` | 120 |
| Pro | 9,99 EUR | `price_1Tp38M3d0y9L6EpqLprdGYw3` | 120 |

Fett ist der verkaufte Preis. Seine Kennung steht in der Liste vorn, die übrigen folgen in dieser
Reihenfolge. Die Minuten heißen `MINUTEN_STARTER=20,25,30`, `MINUTEN_PLUS=50,60` und `MINUTEN_PRO=100,120`.

**Staging, gleich nach dem Merge:** Der Merge allein bringt nur `MINUTEN_STARTER` nach Staging. Bis zum
letzten Schritt verkauft Staging zum alten Preis, die Minuten je Abo stimmen dort nicht, und der
Preis-Wächter kann eine Abweichung melden.

1. Im Render-Dashboard bei `hermes-staging` nachsehen, ob die bisherigen Preise so geordnet sind wie in der
   Tabelle (Starter: 9,99 EUR vor 4,99 EUR). Wenn nicht, die Minuten in Schritt 2 nach der Regel in
   Abschnitt 14 zuordnen.
2. Dort alles **zusammen** speichern:
   - Vor die bisherigen Kennungen setzen: `STRIPE_STARTER_PRICE_ID` `price_1Us72D3d0y9L6EpqokajmpMS`,
     `STRIPE_PLUS_PRICE_ID` `price_1Us73T3d0y9L6EpqWM8OVZwz`, `STRIPE_BUSINESS_PRICE_ID`
     `price_1Us73e3d0y9L6EpqR2R7HWLJ`.
   - `MINUTEN_STARTER=20,25,30`, `MINUTEN_PLUS=50,60`, `MINUTEN_PRO=100,120`.
3. Bei `hermes-ersatz` je Tarif nur die neue Kennung aus Schritt 2 eintragen und ausliefern. Der Ersatz
   versteht keine Liste und berechnet für unbekannte Kennungen den Starter-Preis.
4. Den Workflow `staging` auf `master` starten. Danach muss `/intern/status` von Staging `[20,25,30]`,
   `[50,60]` und `[100,120]` melden.

**Produktion, erst wenn #10249, #10250 und #10350 gemergt sind:** Den Blueprint freigeben, `Hermes` ausliefern,
direkt danach `hermes-web` (`docs/RUNBOOK-LAB-LIVE.md`, „Einen Wert der Produktion aendern“ und „Website
live“). Danach muss `/intern/status` `[20,25,30]`, `[50,60]` und `[100,120]` melden. Dann der Check aus
Abschnitt 14. Zwischen `Hermes` und `hermes-web` keine Pause lassen: Solange die bisherige Website läuft,
und danach in noch offenen Tabs, steht im Angebot zum Hochstufen „undefined Minuten“. Preis und Betrag stimmen.

**Zurück zum alten Betrag mit heutigem Code:** Ein Pull Request nach Abschnitt 14, die alte Kennung nach
vorn, die neue dahinter. Die Minuten sind dann `MINUTEN_STARTER=25,20,30`, `MINUTEN_PLUS=60,50,60` und
`MINUTEN_PRO=120,100,120`.

**Zurück auf einen Stand vor #10261:** Er kann diese Minutenlisten nicht lesen und startet mit ihnen nicht.
Der Knopf „Rollback“ nimmt die alten Werte selbst mit. Vor einem „Manual Deploy“ im Render-Dashboard setzen:

- `MINUTEN_STARTER=25`, `MINUTEN_BESTAND_STARTER=30`, `MINUTEN_PLUS=60`, `MINUTEN_PRO=120`.
- Die drei Preislisten ohne die neue Kennung. Hat schon jemand zum neuen Preis gekauft, die neue Kennung
  hinten anhängen, sonst gilt dieses Abo als unklar.

Direkt nach `Hermes` auch `hermes-web` auf den alten Stand setzen. Sonst wirbt die Website mit den neuen
Preisen und Minuten, während der Server die alten berechnet.

Das ist ein Notbehelf: Der nächste Sync stellt die Werte aus `render.yaml` wieder her. Für noch ältere Stände
gelten die Hinweise in Abschnitt 14 und 15.

## 18. Gutscheincodes anlegen

Hermes setzt keinen Rabatt selbst fest. Die Mails nennen die Beträge der Stripe-Rechnung und die Dauer, die
am Abo steht.

Einen dauerhaften oder mehrmonatigen Gutschein über einen **festen Betrag** in Stripe auf das Produkt des
Tarifs begrenzen („Auf bestimmte Produkte anwenden“). Ohne die Begrenzung verteilt Stripe den Betrag im
ersten Monat auf Tarif und Einrichtung: 5 € auf 7,99 € und 2,00 € ergeben 3,99 € und 1,00 €. Die Mail nennt
dann 3,99 € im Monat, ab dem zweiten Monat bucht Stripe aber nur 2,99 € ab.

Prozentuale Gutscheine und solche nur für die erste Rechnung brauchen die Begrenzung nicht. Mit ihr bleibt
die Einrichtung immer voll zu zahlen, auch bei 100 %.

## 19. Welcher Fassung der AGB ein Kunde zugestimmt hat

Jeder Klick auf „Kaufen“ schreibt einen Eintrag in die Metadaten der Checkout-Sitzung. Im Stripe-Dashboard die
Zahlung öffnen, dort zur Checkout-Sitzung und ihren Metadaten, oder `stripe checkout sessions retrieve cs_…`:

- Name: `zustimmung_2027-01-01T12:00:00.000Z`, der Zeitpunkt in UTC.
- Wert: `Ich stimme den AGB mit Widerrufsbelehrung zu. (AGB-Fassung 0123456789abcdef) Ich verlange ausdrücklich …`

Mehrere Einträge heißen: Der Kunde hat mehrmals geklickt. Für den Kauf gilt der letzte. Ein Eintrag ohne
„AGB-Fassung“ stammt aus der Zeit vor dieser Angabe.

Den AGB-Text zu einer Kennung nennt dieser Befehl, auszuführen im Hauptordner. `SPRACHE` ist `de` oder `en`, je nach
Sprache des Eintrags:

```bash
KENNUNG=0123456789abcdef SPRACHE=de node --input-type=module -e '
import { execFileSync } from "node:child_process";
import { agbKennung } from "./src/billing/agb-zustimmung.ts";
const { KENNUNG, SPRACHE } = process.env;
const datei = `apps/web/src/data/legal/terms.${SPRACHE}.json`;
const git = (...angaben) => execFileSync("git", angaben, { encoding: "utf8" }).trim();
const treffer = git("log", "--format=%h %cs", "--", datei).split("\n")
  .filter((zeile) => agbKennung(JSON.parse(git("show", `${zeile.split(" ")[0]}:${datei}`))) === KENNUNG);
console.log(treffer.map((zeile) => `${zeile}  git show ${zeile.split(" ")[0]}:${datei}`).join("\n") || "Keine Fassung gefunden");
'
```

Wer die Rechnung in `agbKennung` ändert, findet frühere Kennungen mit dem neuen Code nicht mehr. Dann den Befehl auf
einem Stand von damals ausführen.
