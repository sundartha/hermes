import assert from "node:assert/strict";
import test from "node:test";

import * as stripe from "../../scripts/ersatz/stripe.mjs";
import { alleStripeMeldungenZugestellt, kaufeAmErsatz } from "./ersatz-kauf-melden.js";
import { KURZE_STRIPE_PAUSEN } from "./ersatz-starten.js";

const ZEITGRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_ZU_VIELE = 429;
const HTTP_NICHT_VERFUEGBAR = 503;

for (const [nummer, adresse] of [
  [0, "3.18.12.63"],
  [14, "3.120.168.93"],
  [15, "3.18.12.63"],
]) {
  test(`Die Stripe-Meldung Nummer ${nummer} kommt von Stripes Webhook-Adresse ${adresse}`, () => {
    assert.equal(stripe.stripeAbsender(nummer), adresse);
  });
}

async function meldeEinenKauf(t, hermesAntwortet) {
  const { ersatz, empfaenger } = await kaufeAmErsatz(t, hermesAntwortet, KURZE_STRIPE_PAUSEN);
  await alleStripeMeldungenZugestellt(ersatz);
  return { absender: empfaenger.meldungen().map(({ kopf }) => kopf["x-forwarded-for"]).sort(), abgewiesen: (await ersatz.status()).abgewieseneStripeMeldungen };
}

test("Weist Hermes eine der drei Stripe-Meldungen eines Kaufs zweimal mit 429 ab und nimmt sie dann an", ZEITGRENZE, async (t) => {
  const { absender, abgewiesen } = await meldeEinenKauf(t, [HTTP_ZU_VIELE, HTTP_ZU_VIELE, HTTP_OK]);

  await t.test("kommen alle fünf Zustellungen von verschiedenen Webhook-Adressen, die Stripe veröffentlicht", () => {
    assert.deepEqual(absender, ["13.235.122.149", "13.235.14.237", "18.211.135.69", "3.130.192.231", "3.18.12.63"]);
  });
  await t.test("nennt /status 2 abgewiesene Stripe-Meldungen", () => {
    assert.equal(abgewiesen, 2);
  });
});

for (const [fall, hermesAntwortet] of [
  ["Nimmt Hermes die Stripe-Meldung sofort an", [HTTP_OK]],
  ["Scheitert die Stripe-Meldung an einem Serverfehler statt an der Bremse", [HTTP_NICHT_VERFUEGBAR, HTTP_OK]],
]) {
  test(`${fall}, nennt /status 0 abgewiesene Stripe-Meldungen`, ZEITGRENZE, async (t) => {
    assert.equal((await meldeEinenKauf(t, hermesAntwortet)).abgewiesen, 0);
  });
}
