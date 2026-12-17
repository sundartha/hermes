import assert from "node:assert/strict";
import { test } from "node:test";

import { BILLING_SETUP_CHECKOUT_PATH, startBillingSetupCheckout } from "../../apps/web/src/lib/api.js";

async function gesendeterKoerper(sprache, aufruf) {
  const hatte = Object.prototype.hasOwnProperty.call(globalThis, "localStorage");
  const speicher = globalThis.localStorage;
  const abruf = globalThis.fetch;
  const aufrufe = [];
  globalThis.localStorage = { getItem: () => sprache, setItem: () => {}, removeItem: () => {} };
  globalThis.fetch = async (pfad, optionen) => {
    aufrufe.push({ pfad, optionen });
    return { ok: true, status: 200, json: async () => ({ url: "https://checkout.stripe.test/c/1" }) };
  };
  try {
    await aufruf();
  } finally {
    globalThis.fetch = abruf;
    if (hatte) globalThis.localStorage = speicher;
    else delete globalThis.localStorage;
  }
  assert.equal(aufrufe.length, 1);
  assert.equal(aufrufe[0].pfad, BILLING_SETUP_CHECKOUT_PATH);
  const { body } = aufrufe[0].optionen;
  assert.equal(typeof body, "string", "die Seite schickt immer einen Körper mit ihrer Sprache");
  return JSON.parse(body);
}

test("Abo: die Seite schickt Tarif und ihre Sprache, keine eigene Zustimmung", async () => {
  for (const sprache of ["de", "en"]) {
    assert.deepEqual(
      await gesendeterKoerper(sprache, () => startBillingSetupCheckout("starter", { widerrufBeginn: true })),
      { plan: "starter", sprache },
      `Seite ${sprache}: Tarif und Sprache im Körper, die Zustimmung gibt der Kunde auf der Stripe-Seite`,
    );
  }
});

test("Tarif ohne Haken: die Seite schickt Tarif und ihre Sprache", async () => {
  for (const sprache of ["de", "en"]) {
    assert.deepEqual(
      await gesendeterKoerper(sprache, () => startBillingSetupCheckout("business")),
      { plan: "business", sprache },
      `Seite ${sprache}: Sprache im Körper`,
    );
  }
});

test("Karte ohne Tarif: die Seite schickt nur ihre Sprache", async () => {
  for (const sprache of ["de", "en"]) {
    assert.deepEqual(
      await gesendeterKoerper(sprache, () => startBillingSetupCheckout()),
      { sprache },
      `Seite ${sprache}: Sprache im Körper`,
    );
  }
});
