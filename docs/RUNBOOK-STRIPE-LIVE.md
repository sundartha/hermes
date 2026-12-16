# RUNBOOK: Stripe Sandbox -> Live (voller Scope)

Ziel: Echtes Geld. Abos (Starter/Business) UND Hold/Capture beim Onboarding inkl.
echtem Nummernkauf. Kein Code-Change noetig — der Wechsel ist ein reiner
Konfigurations-Cutover (Stripe-Dashboard + Render-Env).

Hinweis Auszahlung: Stripe zahlt auf das im Stripe-Account hinterlegte **Bankkonto**
aus (Standard: automatisch, rollierend). Render ist nur Hosting und bekommt kein Geld.

---

## 0. Vorbedingungen (einmal pruefen)

- [ ] Stripe-Account ist LIVE-aktiviert (Geschaeftsdaten verifiziert, Bankkonto hinterlegt) — laut Owner: ja.
- [ ] Du bist im Stripe-Dashboard und **oben rechts steht NICHT "Testmodus"** (Toggle aus). Alle folgenden Stripe-Schritte passieren im Live-Modus.
- [ ] Render-Zugriff auf den Service `vodafone-agent` (Env-Vars aendern + Deploy ansehen).

## 1. ENTSCHEIDUNGEN (getroffen 2026-07-03)

| # | Entscheidung | Wert | Begruendung |
|---|---|---|---|
| E1 | **Waehrung** | **eur** | Owner-Wunsch EUR; passt zur internen Kosten-Achse (Budget-Guard/`costEur` rechnen bereits EUR) und zu `PAYMENT_CURRENCY=eur` in `render.yaml`. Der Katalog (`src/plans.ts` + Spiegel `apps/web/src/lib/plans.js`) wurde auf `eur` umgestellt (Commit noetig, deployt Gateway UND Static-Site). Preise bleiben 499/999 Cents -> 4,99 EUR / 9,99 EUR. |
| E2 | **Setup-Gebuehr pro Nummer** | **500** (= 5,00 EUR) | Deckt die Provider-Nummernkosten (~1 USD/Monat) plus Puffer, niedrige Einstiegshuerde, Ganzzahl > 0. Jederzeit per Env aenderbar, kein Code. |

> Voraussetzung fuer den Cutover: der EUR-Katalog-Commit ist gemergt und beide
> Render-Services (Gateway + hermes-web) sind damit deployt — sonst zeigt die
> Seite USD, waehrend Stripe EUR abbucht.

## 2. Stripe Live: Produkte + Preise anlegen

Dashboard -> Produktkatalog -> Produkt anlegen (2x):

| Produkt | Preis | Intervall | Waehrung |
|---|---|---|---|
| Hermes Starter | 4,99 EUR (= 499 Cents) | monatlich (recurring) | EUR (E1) |
| Hermes Business | 9,99 EUR (= 999 Cents) | monatlich (recurring) | EUR (E1) |

- Betraege MUESSEN zu `PLAN_CATALOG` in `src/plans.ts` passen (amountCents 499/999) — der Katalog liest Stripe nicht, Uebereinstimmung ist Owner-Verantwortung.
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

Render-Dashboard -> Service `vodafone-agent` -> Environment. ALLE Werte in einem
Rutsch setzen, dann EIN Deploy (sonst Boot-Refusal wegen halber Konfiguration):

| Env-Var | Wert |
|---|---|
| `STRIPE_SECRET_KEY` | `sk_live_...` (Schritt 5) |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` (Schritt 4, Live!) |
| `STRIPE_STARTER_PRICE_ID` | `price_...` Starter (Schritt 2, Live!) |
| `STRIPE_BUSINESS_PRICE_ID` | `price_...` Business (Schritt 2, Live!) |
| `PAYMENT_CURRENCY` | `eur` (E1; steht schon so in render.yaml) |
| `NUMBER_SETUP_FEE_CENTS` | `500` (E2) |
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
4. Nummern-Onboarding: Hold ueber `NUMBER_SETUP_FEE_CENTS` erscheint als PaymentIntent (`requires_capture`), nach Nummernkauf `succeeded` mit `livemode: true`.
5. Nummer existiert real beim Provider (Telnyx-Portal) — echter Kauf, echte Kosten.
6. (entfaellt: Hermes meldet keinen Verbrauch an Stripe.)
7. Aufraeumen: Test-Abo im Stripe-Dashboard kuendigen, Zahlung(en) refunden, ggf. Nummer wieder freigeben.

## 8. Rollback

Die Zahlung selbst laesst sich nicht abschalten. Not-Aus in Render -> Deploy:
`PROVISIONING_ENABLED=false` (kein Nummernkauf, damit kein Hold/Capture dafuer) und
bei Bedarf `OUTBOUND_FROZEN=true` (keine ausgehenden Anrufe).
Keys/Preise/Webhook bleiben stehen. Abos in Stripe laufen weiter.

## 9. Bekannte Risiken (Pre-Mortem, bewusst akzeptiert oder offen)

1. **SCA/3DS (OFFEN, STATUS.md Punkt 4):** `placeHold` laeuft `off_session` — echte
   Karten koennen `authentication_required` werfen (Testkarten nie). Es gibt noch
   KEINEN Recovery-Flow; betroffenes Onboarding schlaegt fehl (fail-closed, kein
   halber Zustand). Akzeptiert fuer den Start; Recovery-Flow als Follow-up.
2. **Echte Nummernkaeufe:** `PROVISIONING_ENABLED=true` kauft echte Nummern
   (gedeckelt durch maxNumbers + Auth + Gates). Kosten laufen beim Provider auf.
3. **Falsches whsec:** Webhook ist fail-closed — mit Test-Secret werden ALLE
   Live-Events abgelehnt, Abos aktivieren nie. Symptom: 4xx in der
   Webhook-Zustellliste (Schritt 7.3).
4. **Preis-Drift:** Stripe-Live-Preis vs. `PLAN_CATALOG` gleicht niemand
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

Tarifwechsel, Kartenwechsel, Rechnungen und Kündigung laufen nur über das
Stripe-Kundenportal. Hermes liest nur die Meldungen ab (`src/billing/abo-abgleich.ts`)
und hat keine eigene Kündigungslogik. Die Einstellungen unten setzt Antonio im
Stripe-Dashboard, zuerst im Testmodus mit je einem Prüfschritt, danach im Live-Konto.
Hermes legt das Portal nicht per API an.

1. **Standard-Konfiguration speichern** (Settings -> Billing -> Customer portal).
   Ohne gespeicherte Konfiguration lehnt Stripe `POST /v1/billing_portal/sessions` ab,
   und die App antwortet auf `/api/self-service/billing/portal` mit `502`.
   Prüfschritt: In der App „Abo verwalten“ öffnen; das Portal erscheint.
2. **Kündigung einschalten, nur zum Periodenende** („Cancel subscriptions“,
   Kündigungszeitpunkt: am Ende des Abrechnungszeitraums, nicht sofort).
   Prüfschritt: „Verträge hier kündigen“ öffnet direkt die Kündigungsseite des
   Portals; nach dem Kündigen zeigt das Abo bei Stripe `cancel_at_period_end=true`,
   Hermes schickt genau eine Bestätigungsmail, und das Abo bleibt bis zum
   Periodenende aktiv.
3. **Tarifwechsel zwischen den Katalogpreisen** („Customers can switch plans“, Produkte
   und Preise wie im Katalog: Quelle `src/plans.ts` und die Preis-Variablen
   `STRIPE_STARTER_PRICE_ID` und `STRIPE_BUSINESS_PRICE_ID` aus
   `src/konfiguration/rohwerte-billing.ts`, nicht hier abgeschrieben), Änderung sofort
   abrechnen, Proration „sofort in Rechnung stellen“, damit eine gescheiterte
   Nachzahlung die Änderung nicht anwendet.
   Prüfschritt: Upgrade mit der Testkarte `4000 0000 0000 0341` (Zahlung schlägt
   fehl): Das Abo zeigt bei Stripe weiter den alten Preis und `pending_update`;
   in Hermes bleibt der alte Tarif. Mit einer funktionierenden Karte gilt der neue
   Tarif mit der nächsten Meldung sofort.
4. **Zahlungsmethode ändern und Rechnungen** („Update payment methods“,
   „Invoice history“) einschalten.
   Prüfschritt: Karte wechseln, alte Rechnung öffnen.
5. **Nichtzahlung**: Unter Revenue Recovery (Retries, „Subscription status“) das Abo
   nach gescheiterten Zahlungsversuchen nach 3 Tagen kündigen lassen.
   Prüfschritt: Im Testmodus mit einer Testuhr oder Karte `4000 0000 0000 0341`
   prüfen, dass Stripe das Abo nach den Versuchen auf `canceled` setzt; Hermes gibt
   dann die Nummer frei, das Login bleibt.

**Live-Bedingung:** Der Kündigungslink der App darf erst live gehen, wenn die
Live-Konfiguration gespeichert ist. Prüfschritt: Im Live-Konto zeigt
Settings -> Billing -> Customer portal eine gespeicherte Konfiguration mit
„Cancel subscriptions“ an. Die Live-Einstellungen setzt Antonio selbst.
