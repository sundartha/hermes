import assert from "node:assert/strict";
import { test } from "node:test";

import { LAUFENDE_KOPIE, STARTER, abo, mitKunde, stripeMit } from "../helpers/abo-verwalten-bestand.js";
import { KUNDE, PREIS_KENNUNG } from "../helpers/abo-verwalten-server.js";
import { jetztS } from "../helpers/stripe-zeitplaene.js";

const UEBERSICHT = "/api/self-service/state";
const STARTER_NEU = Object.freeze({ id: "price_starter_neu_verwalten", object: "price", unit_amount: 999, currency: "eur" });
const PREISE = Object.freeze({ ...PREIS_KENNUNG, starter: `${STARTER_NEU.id},${STARTER.id}` });
const MINUTEN = Object.freeze({
  starter: 25,
  plus: 60,
  business: 120,
  starterAlterPreis: { minuten: 30, verkaufterPreis: STARTER_NEU.id },
});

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

for (const { kunde, preis, minuten } of [
  { kunde: "Bestandskunde auf dem früheren Starter-Preis", preis: STARTER, minuten: 30 },
  { kunde: "Neukunde auf dem neuen Starter-Preis", preis: STARTER_NEU, minuten: 25 },
]) {
  test(`${kunde}: nach der Meldung von Stripe zeigt die Übersicht ${minuten} Minuten`, async () => {
    const stripe = stripeMit({ abos: [abo({ preis })] });
    await mitKunde({ stripe, preise: PREISE, minuten: MINUTEN }, async (h) => {
      assert.equal((await h.melde(meldung(stripe))).status, 200, "Hermes nimmt die Stripe-Meldung an");
      assert.equal(await minutenLautUebersicht(h), minuten);
    });
  });
}

test("Bestandskunde, dessen Preis Hermes noch nicht gespeichert hat: die Übersicht zeigt weiter 30 Minuten", async () => {
  await mitKunde({ stripe: stripeMit({ abos: [abo()] }), kopie: LAUFENDE_KOPIE, preise: PREISE, minuten: MINUTEN }, async (h) => {
    assert.equal(await minutenLautUebersicht(h), 30);
  });
});
