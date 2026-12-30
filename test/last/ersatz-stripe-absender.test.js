import assert from "node:assert/strict";
import test from "node:test";

import * as stripe from "../../scripts/ersatz/stripe.mjs";
import { alleStripeMeldungenZugestellt, kaufeAmErsatz } from "./ersatz-kauf-melden.js";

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
  const { ersatz, empfaenger } = await kaufeAmErsatz(t, hermesAntwortet);
  await alleStripeMeldungenZugestellt(ersatz);
  return { ersatz, meldungen: empfaenger.meldungen() };
}

test("Weist Hermes eine der drei Meldungen eines Kaufs zweimal ab, kommen alle fünf Zustellungen von verschiedenen Webhook-Adressen, die Stripe veröffentlicht", ZEITGRENZE, async (t) => {
  const { meldungen } = await meldeEinenKauf(t, [HTTP_ZU_VIELE, HTTP_ZU_VIELE, HTTP_OK]);
  assert.deepEqual(meldungen.map(({ kopf }) => kopf["x-forwarded-for"]).sort(), ["13.235.122.149", "13.235.14.237", "18.211.135.69", "3.130.192.231", "3.18.12.63"]);
});

for (const [fall, hermesAntwortet, abgewiesen] of [
  ["Nimmt Hermes die Stripe-Meldung sofort an", [HTTP_OK], 0],
  ["Weist Hermes dieselbe Stripe-Meldung zweimal mit 429 ab und nimmt sie dann an", [HTTP_ZU_VIELE, HTTP_ZU_VIELE, HTTP_OK], 2],
  ["Scheitert die Stripe-Meldung an einem Serverfehler statt an der Bremse", [HTTP_NICHT_VERFUEGBAR, HTTP_OK], 0],
]) {
  test(`${fall}, nennt /status ${abgewiesen} abgewiesene Stripe-Meldungen`, ZEITGRENZE, async (t) => {
    const { ersatz } = await meldeEinenKauf(t, hermesAntwortet);
    assert.equal((await ersatz.status()).abgewieseneStripeMeldungen, abgewiesen);
  });
}
