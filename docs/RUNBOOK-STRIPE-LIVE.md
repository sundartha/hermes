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
| E1 | **Waehrung** | **eur** | Owner-Wunsch EUR; passt zur internen Kosten-Achse (Budget-Guard/`costEur` rechnen bereits EUR) und zu `PAYMENT_CURRENCY=eur` in `render.yaml`. Der Katalog (`src/begriffe/plans.ts` + Spiegel `apps/web/src/lib/plans.js`) wurde auf `eur` umgestellt (Commit noetig, deployt Gateway UND Static-Site). Preise bleiben 499/999 Cents -> 4,99 EUR / 9,99 EUR. |
| E2 | **Setup-Gebuehr pro Nummer** | **500** (= 5,00 EUR) | Deckt die Provider-Nummernkosten (~1 USD/Monat) plus Puffer, niedrige Einstiegshuerde, Ganzzahl > 0. Jederzeit per Env aenderbar, kein Code. |

> Voraussetzung fuer den Cutover: der EUR-Katalog-Commit ist gemergt und beide
> Render-Services (Gateway + hermes-web) sind damit deployt — sonst zeigt die
> Seite USD, waehrend Stripe EUR abbucht.

## 2. Stripe Live: Produkte + Preise anlegen

Dashboard -> Produktkatalog -> Produkt anlegen (2x):

| Produkt | Preis | Intervall | Waehrung |
|---|---|---|---|
| Hermes Starter | 4,99 EUR (= 499 Cents) | monatlich (recurring) | EUR (E1) |
| Hermes Pro (intern `business`) | 9,99 EUR (= 999 Cents) | monatlich (recurring) | EUR (E1) |

- Betraege MUESSEN zu `PLAN_CATALOG` in `src/begriffe/plans.ts` passen (amountCents 499/999) — der Katalog liest Stripe nicht, Uebereinstimmung ist Owner-Verantwortung.
- Beide **`price_...`-IDs notieren** (Live-IDs, nicht die Test-IDs!).

**Check:** Beide Preise erscheinen im Live-Produktkatalog als "Wiederkehrend / Monatlich".

## 3. (entfaellt)

Hermes meldet keinen Verbrauch an Stripe; es gibt keine Meter im Stripe-Dashboard anzulegen.

## 4. Stripe Live: Webhook-Endpoint anlegen

Dashboard -> Entwickler -> Webhooks -> Endpoint hinzufuegen (im LIVE-Modus):

- URL: `https://vodafone-agent.onrender.com/webhooks/stripe`
- API-Version des Endpunkts: `2026-05-27.dahlia` (Hermes stellt dieselbe Version im Client fest ein, Quelle: Konstante in `src/billing/stripe.ts`).
- Events (jedes ist nur ein Weckruf: Hermes fragt danach Stripe, was gilt; Quelle: `src/routes/stripe-webhook.ts`):
  - `checkout.session.completed`
  - `customer.subscription.created`
  - `customer.subscription.updated`
  - `customer.subscription.deleted`
  - `customer.subscription.paused`
  - `customer.subscription.resumed`
  - `invoice.paid`
  - `invoice.payment_failed`
  - `invoice.payment_action_required`
- Das **Signing-Secret `whsec_...` notieren** (Live-Secret; das Test-Secret ist ein anderes!).

**Check:** Endpoint steht im Live-Modus auf "Aktiv".

## 5. Stripe Live: Secret-Key holen

Dashboard -> Entwickler -> API-Schluessel (Live-Modus) -> `sk_live_...` kopieren.

- **NIEMALS committen, loggen oder in Chat/Tickets einfuegen** (Repo-Regel 4).
- Einziger Bestimmungsort: Render-Dashboard (Schritt 6).
- Rotation spaeter: "Roll key" mit Ablauf-Frist (siehe `PLAN-SECURITY.md`, Abschnitt
  `SECRETS-HYGIENE`).

## 6. Render: Env umstellen

Render-Dashboard -> Service `Hermes` -> Environment. ALLE Werte in einem
Rutsch setzen, dann EIN Deploy (sonst Boot-Refusal wegen halber Konfiguration):

| Env-Var | Wert |
|---|---|
| `STRIPE_SECRET_KEY` | `sk_live_...` (Schritt 5) |
| `STRIPE_PUBLISHABLE_KEY` | `pk_live_...` (Stripe-Dashboard, Entwickler, API-Schlüssel); ohne ihn antwortet der Kauf auf unserer Seite mit 503, mit einem unpassenden Wert startet der Server nicht. Vor Live einmal im Testmodus eine Sitzung mit `ui_mode=elements` kaufen und prüfen: Nimmt Stripe alle Felder an (`locale`, `billing_address_collection`, `tax_id_collection`, `allow_promotion_codes`)? Berechnet es bei Name und Land die Steuer für Deutschland? Bleibt nach abgelehnter Karte ein Abo `incomplete` zurück (das würde einen neuen Versuch sperren)? Nimmt Stripe Metadaten an einer abgeschlossenen Sitzung an (sonst kommt der Alarm aus Abschnitt 13 mehrfach)? Lehnt Stripe die Liste der Sitzungen für einen gelöschten Kunden ab (dann bekämen seine Meldungen dauerhaft 503)? Kommt der Name aus `updateIndividualName` in `customer_details.individual_name` und auf der Rechnung an? Nimmt Stripe `name_collection` zusammen mit `tax_id_collection` an, auch für einen vorhandenen Kunden ohne Namen? Erhebt das Stripe-Feld bei `billing_address_collection=auto` das Land für jede Zahlungsart, auch für PayPal und Klarna? Hermes übernimmt dieses Land (`customer.address.country`) beim ersten Abgleich eines neuen Abos eines Kunden ohne Nummer als Land des Kunden; fehlt es, bleibt das bisherige. Bleibt die Browserkonsole ohne Verstoß gegen die Inhaltsrichtlinie, auch bei PayPal, Klarna und Bankfreigabe (`https://maps.googleapis.com` ist nicht erlaubt, weil wir kein Adressfeld zeigen)? Lädt das Stripe-Feld unsere Schrift? Nimmt Stripe `confirm({ email })` bei einem vorhandenen Kunden mit hinterlegter E-Mail an? Außerdem ohne Konto die Bezahlseite in zwei Tabs öffnen und im ersten kaufen (seine Sitzung hat der zweite beendet): Kommt dort eine neue Sitzung mit neuem Zahlungsfeld? |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` (Schritt 4, Live!) |
| `STRIPE_STARTER_PRICE_ID` | `price_...` Starter (Schritt 2, Live!) |
| `STRIPE_BUSINESS_PRICE_ID` | `price_...` Business (Schritt 2, Live!) |
| `STRIPE_NUMBER_SETUP_PRICE_ID` | `price_...` einmaliger Preis „Einrichtung Rufnummer“ (Schritt 2, Live!) |
| `PAYMENT_CURRENCY` | `eur` (E1; steht schon so in render.yaml) |
| `PROVISIONING_ENABLED` | `true` (sonst kein Kauf -> kein Capture) |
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

1. Onboarding-Flow als neuer Tenant durchlaufen: Karte im Checkout (setup-Mode) speichern.
2. Abo buchen (Starter reicht). Erwartung: Abbuchung ueber den Live-Price, Tenant-Plan aktiv.
3. Stripe-Dashboard -> Webhook-Endpoint -> Ereignisse: `customer.subscription.created` mit **HTTP 2xx** zugestellt (nicht "Fehlgeschlagen"). Ein 4xx heisst fast immer: Test-`whsec` statt Live-`whsec` in Render.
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
   (gedeckelt durch maxNumbers + Auth + Gates). Kosten laufen beim Provider auf.
2. **Falsches whsec:** Webhook ist fail-closed — mit Test-Secret werden ALLE
   Live-Events abgelehnt, Abos aktivieren nie. Symptom: 4xx in der
   Webhook-Zustellliste (Schritt 7.3).
3. **Preis-Drift:** Stripe-Live-Preis vs. `PLAN_CATALOG` gleicht niemand
   automatisch ab. Bei jeder Preisaenderung BEIDE Stellen pflegen (+ Spiegel
   `apps/web/src/lib/plans.js`).

## 10. Rabattcode fuer den Owner-Smoke (Coupon + Promotion Code)

Seit dem Discount-Umbau laeuft der Erst-Abschluss (Kachel-Flow MIT Plan) ueber
Stripe-Checkout im **subscription-Mode**: Karte + Abo entstehen in EINEM gehosteten
Schritt, und Stripe zeigt dort ein natives Rabattcode-Feld. Damit laesst sich
Schritt 7 ohne echte Belastung fahren. Alles Folgende ist NUR Stripe-Dashboard
(Live-Modus), kein Code:

1. Dashboard -> Produktkatalog -> **Coupons** -> "+ Neuer Coupon":
   - Typ: Prozentrabatt, **100 %**
   - Dauer (duration): **Einmalig (once)** — rabattiert NUR die erste Rechnung.
     Das Abo verlaengert sich danach zum vollen Preis (fuer den Smoke egal:
     Abo wird in Schritt 7.7 sowieso gekuendigt).
2. Im Coupon -> **"Promotion Code hinzufuegen"**:
   - Code: z.B. `OWNER100`
   - **Maximale Einloesungen: 1** (oder den Code an den eigenen Stripe-Customer
     binden), optional Ablaufdatum (z.B. +7 Tage).
3. Smoke (Schritt 7): im Stripe-Checkout unter dem Kartenformular
   "Gutscheincode hinzufuegen" -> `OWNER100` -> erste Rechnung 0,00 EUR;
   Karte wird trotzdem gespeichert, Abo + Webhook-Events laufen normal.
4. Restriktion lebt KOMPLETT in Stripe (Design-Entscheidung 2026-07-03):
   die App validiert keine Codes. Leakt ein Code, begrenzen NUR
   max_redemptions/Ablauf/Customer-Bindung den Schaden -> Codes knapp halten.

Hinweis zu 7.1/7.2: mit getragenem Plan speichert der Checkout die Karte UND legt
das Abo direkt an (subscription-Mode) — Schritt 7.2 ("Abo buchen") passiert also
schon im Checkout selbst. Der reine "Karte hinzufuegen"-Flow ohne Plan bleibt
setup-Mode wie beschrieben. Das SCA/3DS-Risiko aus 9.1 ist damit NUR fuer den
Erst-Abschluss geloest (Checkout ist on-session); fuer den Plan-Wechsel ueber
`/subscribe` (Karte on-file) bleibt es offen.

## 11. Kundenportal (Tarif, Karte, Rechnungen, Kündigung)

Abo, Kündigung und Zahlungsmittel verwaltet der Kunde auf unserer Seite `/app/bezahlen`.
Die Website verlinkt das Stripe-Kundenportal nicht mehr, sein Endpunkt
`/api/self-service/billing/portal` besteht noch. Kündigen und Zurücknehmen kann Hermes selbst
(`POST /api/self-service/billing/subscription/cancel` und `/resume`,
`src/billing/abo-auftrag.ts`), den Betrag für den Wechsel zu Pro anzeigen
(`GET /api/self-service/billing/subscription/upgrade-preview`,
`src/billing/pro-wechsel.ts`), zu Pro wechseln
(`POST /api/self-service/billing/subscription/upgrade`), einen noch unbezahlten Wechsel
zu Pro abbrechen (`POST /api/self-service/billing/subscription/abort-upgrade`, storniert
die Wechselrechnung und merkt nie Starter vor) und Starter zum Periodenende
vormerken (`POST /api/self-service/billing/subscription/downgrade`, Zeitplan in
`src/billing/starter-vormerken.ts`). Das hebt eine Kündigung nur auf, wenn der Körper
`liftsCancellation: true` enthält, sonst antwortet Hermes 409 `cancellation_pending`.
Bei Pro bleiben (`POST /api/self-service/billing/subscription/keep-pro`) löst nur den
vorgemerkten Starter, bucht nie ab und lässt eine Kündigung stehen. Auch das Zahlungsmittel kann Hermes selbst
wechseln (`POST /api/self-service/billing/payment-method` und `/payment-method/confirm`,
`src/billing/zahlungsmittel-wechsel.ts`): Stripe richtet es per SetupIntent ein, Hermes
setzt es am Abo und schreibt einen Zeitplan mit vorgemerktem Starter neu. Ein offener
Wechsel zu Pro wird dabei storniert. Ist die Zahlung des Abos offen, bezahlt Hermes
dessen offene Rechnungen sofort mit dem neuen Mittel (älteste zuerst, bis zum ersten
Misserfolg), sonst wird nichts abgebucht. `/payment-method/confirm` nennt in
`announcedCents`, welchen Betrag der Kunde vor dem Klick gesehen hat (fehlt er, gilt 0).
Ist mehr fällig, antwortet Hermes 409 `amount_not_announced` und ändert bei Stripe nichts. Der Auftrag zu Pro (`/upgrade`) hebt einen
vorgemerkten Starter und eine Kündigung auf, bei laufendem Starter erst nach der
Zahlung. Auch er hebt eine Kündigung nur mit `liftsCancellation: true` auf, sonst antwortet
Hermes 409 `cancellation_pending` und ändert bei Stripe nichts. Kommt derselbe Auftrag
(gleiches `prorationDate`) noch einmal und Pro läuft schon, hebt er nur die Kündigung auf,
die schon beim ersten Mal stand. Den Stand liest Hermes aus Stripe ab (`src/billing/abo-abgleich.ts`). Die Einstellungen unten setzt Antonio im
Stripe-Dashboard, zuerst im Testmodus mit je einem Prüfschritt, danach im Live-Konto.
Hermes legt das Portal nicht per API an.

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
Zeitplan aus dem Portal: Der Gutschein beginnt nicht neu. Außerdem bei Kündigung
mit angehängtem Zeitplan prüfen, ob das Lösen des Zeitplans die Kündigung mit
entfernt.

Pflichtprüfung zum Wechsel des Zahlungsmittels: Im Testmodus bei vorgemerktem
Starter eine neue Karte hinterlegen und die Testuhr über das Periodenende stellen: Die
Starter-Rechnung läuft über die neue Karte. Außerdem nach dem Vormerken die Karte im
alten Portal wechseln und prüfen, welche Karte im Starter-Monat gilt, und bei
angehängtem Zeitplan prüfen, ob Stripe die Portal-Links `ziel=kuendigen` und `ziel=pro`
annimmt.

Pflichtprüfung zum Bezahlen offener Rechnungen: Im Testmodus ein Abo auf Zahlung offen
bringen und nacheinander eine Karte mit Ablehnung (`402`, Rechnung bleibt offen), mit
Bankfreigabe und eine funktionierende hinterlegen. Danach ist das Abo aktiv. iDEAL,
Bancontact und ähnliche entweder prüfen oder im Dashboard auslassen: Stripe legt für
spätere Abbuchungen vermutlich eine eigene SEPA-Lastschrift an, Hermes nimmt aber das
Mittel der Einrichtung. Außerdem die Karte wechseln, während eine Wechselzahlung läuft,
diese scheitern lassen und prüfen, ob Stripe die Rechnung mit der neuen Karte erneut
versucht.

Pflichtprüfung zum Wechsel auf Pro: Im Testmodus Vorschau abrufen und wechseln.
Der abgebuchte Betrag muss gleich dem angezeigten sein. Kommt schon bei der
Vorschau `502`, nicht live gehen. Außerdem mit den Testkarten für Ablehnung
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

1. **Standard-Konfiguration speichern** (Settings -> Billing -> Customer portal).
   Ohne gespeicherte Konfiguration lehnt Stripe `POST /v1/billing_portal/sessions` ab,
   und die App antwortet auf `/api/self-service/billing/portal` mit `502`.
   Prüfschritt: Angemeldet mit Abo `/api/self-service/billing/portal` im Browser öffnen;
   das Portal erscheint.
2. **Kündigung einschalten, nur zum Periodenende** („Cancel subscriptions“,
   Kündigungszeitpunkt: am Ende des Abrechnungszeitraums, nicht sofort).
   Prüfschritt: `/api/self-service/billing/portal?ziel=kuendigen` öffnet direkt die
   Kündigungsseite des Portals; nach dem Kündigen zeigt das Abo bei Stripe `cancel_at_period_end=true`,
   Hermes schickt genau eine Bestätigungsmail, und das Abo bleibt bis zum
   Periodenende aktiv.
3. **Tarifwechsel zwischen den Katalogpreisen** („Customers can switch plans“, Produkte
   und Preise wie im Katalog: Quelle `src/begriffe/plans.ts` und die Preis-Variablen
   `STRIPE_STARTER_PRICE_ID` und `STRIPE_BUSINESS_PRICE_ID` aus
   `src/konfiguration/rohwerte-billing.ts`, nicht hier abgeschrieben), Änderung sofort
   abrechnen, Proration „sofort in Rechnung stellen“, damit eine gescheiterte
   Nachzahlung die Änderung nicht anwendet.
   Prüfschritt: Upgrade mit der Testkarte `4000 0000 0000 0341` (Zahlung schlägt
   fehl): Das Abo zeigt bei Stripe weiter den alten Preis und `pending_update`;
   in Hermes bleibt der alte Tarif. Mit einer funktionierenden Karte gilt der neue
   Tarif mit der nächsten Meldung sofort.
   Prüfschritt: `/api/self-service/billing/portal?ziel=pro` öffnet bei laufendem Starter-Abo direkt die
   Bestätigungsseite mit anteiligem Betrag und führt danach zu `/app#abrechnung`.
   Nach der fehlgeschlagenen Nachzahlung oben den Link noch einmal öffnen: Lehnt
   Stripe die Sitzung ab, antwortet die App mit `502`.
4. **Zahlungsmethode ändern und Rechnungen** („Update payment methods“,
   „Invoice history“) einschalten.
   Prüfschritt: Karte wechseln, alte Rechnung öffnen.
   Unter „Customer information“ bleibt „Tax ID“ aus: Hermes ist nur für Privatkunden,
   der Checkout fragt deshalb auch keine USt-IdNr. ab.
5. **Nichtzahlung**: Unter Revenue Recovery (Retries, „Subscription status“) das Abo
   nach gescheiterten Zahlungsversuchen nach 3 Tagen kündigen lassen.
   Prüfschritt: Im Testmodus mit einer Testuhr oder Karte `4000 0000 0000 0341`
   prüfen, dass Stripe das Abo nach den Versuchen auf `canceled` setzt; Hermes gibt
   dann die Nummer frei, das Login bleibt.

**Live-Bedingung:** Solange der Portal-Endpunkt besteht, muss die Live-Konfiguration
gespeichert sein. Prüfschritt: Im Live-Konto zeigt
Settings -> Billing -> Customer portal eine gespeicherte Konfiguration mit
„Cancel subscriptions“ an. Für `ziel=pro` gilt: Die
Live-Konfiguration muss den Tarifwechsel eingeschaltet haben und den Pro-Preis zur
Auswahl anbieten, sonst antwortet die App mit `502`. Die Live-Einstellungen setzt
Antonio selbst.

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
- [ ] **Steuerverhalten "inklusive"** fuer Starter, Pro und die
  Einrichtungsposition, am Preis oder als Standard. Bei "exklusiv" kaeme die
  Steuer obendrauf, und Pro kostete 11,89 EUR statt 9,99 EUR.
- [ ] **AGB und Preisangaben auf der Website** nennen dieselben Betraege als
  Endpreise (`apps/web/src/data/legal/terms.de.json`, `terms.en.json`,
  `apps/web/src/lib/i18n.js`, `apps/web/src/pages/index.astro`); gegenueber
  Verbrauchern ist der Gesamtpreis mit Steuer zu nennen.
- [ ] **Probe im Testmodus:** Eine Buchung Pro fuer eine deutsche Adresse zeigt
  fuer den Tarif 9,99 EUR, die Steuer ist darin enthalten. Die einmalige
  Einrichtungsposition erhoeht die erste Gesamtsumme um ihren Endpreis.

Fuer Staging gelten die ersten beiden Punkte im Testmodus des Stripe-Kontos; bis
dahin koennen Probebuchungen dort scheitern.

**Uebergang beim Deploy:** Der Idempotency-Key der Checkout-Sitzung haengt nur an
Mandant, Tarif, Preis und Kunde. Wer kurz vor dem Deploy eine Bezahlseite
geoeffnet hat und danach denselben Tarif erneut oeffnet, wird von Stripe
abgewiesen, bis der Schluessel verfaellt (fruehestens nach 24 Stunden). Das ist
einmalig und wird hingenommen. Das gilt bei jedem Deploy, der die Felder oder Texte
der Bezahlseite ändert, auch beim Entfernen der USt-IdNr.-Abfrage.

## 13. Alarm „bezahlter Kauf ohne Konto“

Jemand hat ohne Anmeldung bezahlt, und es gibt dazu kein Konto. Der Alarm nennt
Ursache, Stripe-Kunde (`cus_…`), Abo (`sub_…`) und, falls vorhanden, den
betroffenen Mandanten. Die E-Mail steht beim Kunden im Stripe-Dashboard. Je
Kunde und Ursache kommt ein Alarm; den Vermerk `alarm_<ursache>` trägt die
Checkout-Sitzung in ihren Metadaten.

Stripe wiederholt eine Meldung nur begrenzt lange. Nach dem Beheben deshalb im
Dashboard das Ereignis `checkout.session.completed` erneut senden.

### `konto_vergeben`

Die E-Mail oder der Mandant gehört schon jemand anderem. Es entsteht kein Konto,
auch nicht durch Wiederholen. Mit dem Käufer klären, ob er das bestehende Konto
meint. Dann in Stripe das neue Abo kündigen und die Zahlung erstatten.

### `abo_unklar`

Stripe zeigt zu dem Kunden kein Abo, mehrere laufende Abos oder einen Preis, der
zu keinem Tarif gehört. Bei einem unbekannten Preis `STRIPE_STARTER_PRICE_ID` und
`STRIPE_BUSINESS_PRICE_ID` berichtigen. Bei mehreren Abos die überzähligen
kündigen und erstatten. Danach das Ereignis erneut senden.

### `konto_gescheitert`

WorkOS, Stripe oder die Datenbank hat nicht mitgemacht. Im Log nach dem
Stripe-Kunden suchen, die Störung beheben (bei WorkOS auch
`WORKOS_MANAGEMENT_API_KEY` und sein Schreibrecht prüfen) und das Ereignis erneut
senden.
