import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import express from "express";
import { makeBillingRoutes } from "../../src/routes/api-billing.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeStripeWebhookRoute } from "../../src/routes/stripe-webhook.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const TENANT = "t-h11";

function stubStore() {
  return {
    tenantStripe: () => ({ customerId: "cus_h11" }),
    setTenantStripe: () => {},
  };
}

async function mitApp(billing, ablauf, { audit = () => {}, store = stubStore(), costTruing } = {}) {
  const app = express();
  app.use(express.json());
  app.use(
    makeBillingRoutes({
      config: withConfigNamespaces({ paymentEnabled: true, publicUrl: "https://agent.test" }),
      store,
      audit,
      billing,
      costTruing,
      operatorAuth: operatorAuthPassThrough(),
      tenant: { requireTenant: () => TENANT },
    }),
  );
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    await ablauf(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("h11 cost-truing sweep: Audit nennt uebersprungen und Deckung, ohne Deckung einen Strich", async () => {
  const audits = [];
  const ergebnisse = [{ skipped: false, coveragePercent: 75 }, { skipped: true }];
  const costTruing = { runCostTruingSweep: () => Promise.resolve(ergebnisse.shift()) };
  await mitApp(
    {},
    async (base) => {
      await abrufMitFrist(`${base}/api/billing/cost-truing/sweep`, { method: "POST" });
      await abrufMitFrist(`${base}/api/billing/cost-truing/sweep`, { method: "POST" });
    },
    { audit: (aktion, _req, detail) => audits.push([aktion, detail]), costTruing },
  );
  assert.deepEqual(audits, [
    ["cost_truing_sweep", "skipped=false deckung=75%"],
    ["cost_truing_sweep", "skipped=true deckung=-%"],
  ]);
});

function signiert(koerper) {
  const zeit = Math.floor(Date.now() / 1000);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${koerper}`).digest("hex");
  return { rawBody: Buffer.from(koerper), headers: { "stripe-signature": `t=${zeit},v1=${mac}` } };
}

function webhookMitWurf(wurf) {
  return makeStripeWebhookRoute({
    config: withConfigNamespaces({ paymentEnabled: true, stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS }),
    store: new Proxy(
      {},
      {
        get: () => () => {
          throw wurf;
        },
      },
    ),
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
