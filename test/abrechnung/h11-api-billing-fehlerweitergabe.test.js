import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeStripeWebhookRoute } from "../../src/routes/stripe-webhook.ts";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const GEMELDET_AM = "2026-12-29 18:00:00.000001+00";

function signiert(koerper) {
  const zeit = Math.floor(Date.now() / 1000);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${koerper}`).digest("hex");
  return { rawBody: Buffer.from(koerper), headers: { "stripe-signature": `t=${zeit},v1=${mac}` } };
}

function webhookMitWurf(wurf) {
  return makeStripeWebhookRoute({
    mandantFuerStripeKunde: () => {
      throw wurf;
    },
    sendeAlarm: () => {},
    config: withConfigNamespaces({ paymentEnabled: true, stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS }),
    store: { stripeAbgleich: { melde: async () => GEMELDET_AM, uhr: async () => GEMELDET_AM } },
    audit: () => {},
    accounts: {},
    sessions: {},
    billing: {},
    provision: async () => {},
  });
}

async function webhookAufrufen(t, wurf, ereignis) {
  const zeilen = [];
  t.mock.method(console, "error", (...args) => zeilen.push(args.join(" ")));
  const antwort = { codes: [], status(code) { this.codes.push(code); return this; }, json() { return this; } };
  await webhookMitWurf(wurf)(signiert(JSON.stringify(ereignis)), antwort);
  assert.deepEqual(antwort.codes, [503]);
  return zeilen;
}

const AENDERUNG = { type: "customer.subscription.updated", data: { object: { id: "sub_h11", customer: "cus_h11", status: "active", metadata: { tenant_ref: "t_h11", plan_slug: "starter" } } } };

test("h11 stripe-webhook: ein Fehler beim Anwenden steht mit Ereignis-Kennung und Meldung im Log", async (t) => {
  const zeilen = await webhookAufrufen(t, new Error("kaputt"), { id: "evt_h11", ...AENDERUNG });
  assert.deepEqual(zeilen, ["[stripe-webhook] Ereignis nicht angewendet event=evt_h11: kaputt"]);
});

test("h11 stripe-webhook: ein geworfener Text und ein Ereignis ohne Kennung stehen als Text im Log", async (t) => {
  const zeilen = await webhookAufrufen(t, "kein Error", AENDERUNG);
  assert.deepEqual(zeilen, ["[stripe-webhook] Ereignis nicht angewendet event=undefined: kein Error"]);
});
