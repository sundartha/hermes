import assert from "node:assert/strict";
import { test } from "node:test";

import { LAUFENDE_KOPIE, STARTER, abo, mitKunde, stripeMit } from "../helpers/abo-verwalten-bestand.js";
import { KUNDE, PREIS_KENNUNG } from "../helpers/abo-verwalten-server.js";
import { kontingentAus } from "../helpers/freie-minuten.js";
import { jetztS } from "../helpers/stripe-zeitplaene.js";

const UEBERSICHT = "/api/self-service/state";
const STARTER_NEU = Object.freeze({ id: "price_starter_neu_verwalten", object: "price", unit_amount: 799, currency: "eur" });
const STARTER_MITTEL = Object.freeze({ id: "price_starter_mittel_verwalten", object: "price", unit_amount: 999, currency: "eur" });
const PREISE = Object.freeze({ ...PREIS_KENNUNG, starter: `${STARTER_NEU.id},${STARTER_MITTEL.id},${STARTER.id}` });
const minutenJePreis = () => kontingentAus({ MINUTEN_STARTER: "20,25,30", STRIPE_STARTER_PRICE_ID: PREISE.starter });

async function minutenLautUebersicht({ hole }) {
  const { status, body } = await hole(UEBERSICHT);
  assert.equal(status, 200, `der Kunde sieht seine Übersicht, Antwort: ${JSON.stringify(body)}`);
  return body.quota.includedMinutes;
}

const meldung = (stripe) => ({
  id: "evt_starter_minuten",
  type: "customer.subscription.updated",
  created: jetztS(),
  data: { object: stripe.objekt(KUNDE.abo) },
});

test("Bestandskunde auf dem vorigen Starter-Preis: nach der Meldung von Stripe zeigt die Übersicht 25 Minuten", async () => {
  const stripe = stripeMit({ abos: [abo({ preis: STARTER_MITTEL })] });
  await mitKunde({ stripe, preise: PREISE, minuten: minutenJePreis() }, async (h) => {
    assert.equal((await h.melde(meldung(stripe))).status, 200, "Hermes nimmt die Stripe-Meldung an");
    assert.equal(await minutenLautUebersicht(h), 25);
  });
});

test("Bestandskunde, dessen Preis Hermes noch nicht gespeichert hat: die Übersicht zeigt 30 Minuten, den ältesten Stand", async () => {
  await mitKunde({ stripe: stripeMit({ abos: [abo()] }), kopie: LAUFENDE_KOPIE, preise: PREISE, minuten: minutenJePreis() }, async (h) => {
    assert.equal(await minutenLautUebersicht(h), 30);
  });
});
