import assert from "node:assert/strict";
import test from "node:test";

import * as stripe from "../../scripts/ersatz/stripe.mjs";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { antworteMit, starteEmpfaenger, starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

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

async function sende(ersatz, pfad, { typ, koerper }) {
  const antwort = await ersatz.hole(pfad, { method: "POST", headers: { ...ZUGANGS_KOPF, "content-type": typ }, body: koerper });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `POST ${pfad}: ${text}`);
  return JSON.parse(text);
}

async function meldeEinenKauf(t, hermesAntwortet) {
  const empfaenger = await starteEmpfaenger(t, (meldung, antwort) => antworteMit(antwort, hermesAntwortet[empfaenger.meldungen().length - 1]));
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: empfaenger.url });
  const felder = { mode: "subscription", ui_mode: "elements", return_url: "https://agent.test/rueckkehr", "line_items[0][price]": PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID };
  const { id } = await sende(ersatz, "/v1/checkout/sessions", { typ: "application/x-www-form-urlencoded", koerper: new URLSearchParams(felder).toString() });
  await sende(ersatz, "/ersatz/kasse-bezahlen", { typ: "application/json", koerper: JSON.stringify({ kasse: id, email: "kaeufer@last.invalid" }) });
  const meldungen = await warteBis(t, { quellen: [empfaenger.quelle] }, () => (empfaenger.meldungen().length === hermesAntwortet.length ? empfaenger.meldungen() : null));
  return { ersatz, meldungen };
}

test("Weist Hermes eine Stripe-Meldung ab, kommt jede Wiederholung von der nächsten Webhook-Adresse, die Stripe veröffentlicht", ZEITGRENZE, async (t) => {
  const { meldungen } = await meldeEinenKauf(t, [HTTP_ZU_VIELE, HTTP_ZU_VIELE, HTTP_OK]);
  assert.deepEqual(meldungen.map(({ kopf }) => kopf["x-forwarded-for"]), ["3.18.12.63", "3.130.192.231", "13.235.14.237"]);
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
