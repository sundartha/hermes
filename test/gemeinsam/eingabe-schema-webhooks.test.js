import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { makeStripeWebhookRoute } from "../../src/billing/routen/stripe-webhook.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { kundenzustandAus } from "../../src/billing/kundenzustand.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

const HTTP_BAD_REQUEST = 400;
const HTTP_OK = 200;
const MS_PER_SECOND = 1000;
const SECRET = STRIPE_ROUTEN_GEHEIMNIS;
const BODY = JSON.stringify({ id: "evt_s", type: "ping" });

function fakeRes() {
  const res = { statusCode: HTTP_OK, body: null };
  res.status = (code) => Object.assign(res, { statusCode: code });
  res.json = (body) => Object.assign(res, { body });
  return res;
}

async function stripeAntwort(headers) {
  const handler = makeStripeWebhookRoute({
    sendeAlarm: () => {},
    config: withConfigNamespaces({ paymentEnabled: true, stripeWebhookSecret: SECRET }),
    store: {},
    audit: () => {},
    accounts: {},
    sessions: {},
    billing: {},
    provision: async () => {},
  });
  const res = fakeRes();
  await handler({ rawBody: Buffer.from(BODY), headers }, res);
  return res;
}

function signiert(t, mac) {
  const echt = crypto.createHmac("sha256", SECRET).update(`${t}.${BODY}`).digest("hex");
  return `t=${t},v1=${mac ?? echt}`;
}

test("Stripe-Route: Signaturkopf fehlt, ist leer oder hat falsche Länge -> 400 invalid_signature", async () => {
  const jetzt = Math.floor(Date.now() / MS_PER_SECOND);
  for (const header of [undefined, "", signiert(jetzt, "ab"), signiert(jetzt, "0".repeat(64))]) {
    const res = await stripeAntwort({ "stripe-signature": header });
    assert.equal(res.statusCode, HTTP_BAD_REQUEST, JSON.stringify(header));
    assert.deepEqual(res.body, { error: "invalid_signature" });
  }
});

for (const { fall, zahlungsart, kennung, art } of [
  { fall: "nur die Kennung", zahlungsart: "pm_1", kennung: "pm_1", art: null },
  { fall: "Kennung und Art", zahlungsart: { id: "pm_2", type: "card" }, kennung: "pm_2", art: "card" },
  { fall: "eine Art mit unerlaubten Zeichen", zahlungsart: { id: "pm_3", type: "Karte!" }, kennung: "pm_3", art: null },
  { fall: "eine leere Art", zahlungsart: { id: "pm_4", type: "" }, kennung: "pm_4", art: null },
  { fall: "null", zahlungsart: null, kennung: null, art: null },
  { fall: "nichts", zahlungsart: undefined, kennung: null, art: null },
  { fall: "eine Zahl", zahlungsart: 7, kennung: null, art: null },
]) {
  test(`Nennt Stripe als Zahlungsmittel des Abos ${fall}, liest Hermes die Kennung ${kennung} und die Art ${art}`, () => {
    const abo = stripeAbo({ id: "sub_1", preis: "price_starter", zahlungsart });
    const { paymentMethodId, paymentMethodType } = kundenzustandAus([abo], { tarifZuPreis: new Map([["price_starter", "starter"]]), kennungInKopie: null });
    assert.deepEqual({ paymentMethodId, paymentMethodType }, { paymentMethodId: kennung, paymentMethodType: art });
  });
}

test("Nennt Stripe ein Zahlungsmittel ohne Kennung oder mit leerer Kennung, gilt beim Kunden keines als hinterlegt", async () => {
  const { store } = await makePgTestStore();
  for (const [tenant, zahlungsart] of [["t_ohne_kennung", { type: "card" }], ["t_leere_kennung", ""]]) {
    await legeMandantAn(store, tenant);
    await abgleichMitAbos({ tenant, store, abos: [stripeAbo({ id: `sub_${tenant}`, zahlungsart })] });
    const { paymentMethodId, paymentMethodType } = (await store.aboGelesen(tenant)).stripe;
    assert.deepEqual({ paymentMethodId, paymentMethodType }, { paymentMethodId: null, paymentMethodType: null }, tenant);
  }
});

