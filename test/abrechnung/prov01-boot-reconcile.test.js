import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../../src/begriffe/nummern.ts";
import { TENANT_STATUS, KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { PROVISION_NUMBER_JOB, PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";

const ZAHLUNGSART_KARTE = "card";
const NUMBER_ID = "num_x";
const ORDER_KEY = `hermes-${NUMBER_ID}`;
const PROVISION_KEY = `provision_${NUMBER_ID}`;
const ORDERED_E164 = "+12025550101";
const PROVIDER_NUMBER_ID = "num_ext_1";
const ONE_HOUR_MS = 3600000;
const ZEITGRENZE_MS = 120_000;
const HOLD_WEGEN_ZUSTAND = /\[provision-reconcile\] hold .*grund=mid_flight/;
const HOLD_ZU_ALT = /\[provision-reconcile\] hold .*grund=too_old/;

async function startTelnyxOrderIdempotentMock({ seedPreOrder = false } = {}) {
  const orders = new Map();
  const orderCreations = {};
  const orderPosts = [];
  const create = (key) => {
    orders.set(key, { id: "ord_sub_1", phone_number: ORDERED_E164 });
    orderCreations[key] = (orderCreations[key] || 0) + 1;
  };
  if (seedPreOrder) create(ORDER_KEY);

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url.startsWith("/v2/available_phone_numbers"))
        return res.end(JSON.stringify({ data: [{ phone_number: ORDERED_E164 }] }));
      if (req.url === "/v2/number_orders" && req.method === "POST") {
        const key = JSON.parse(body).customer_reference;
        orderPosts.push(key);
        if (!orders.has(key)) create(key);
        const order = orders.get(key);
        return res.end(
          JSON.stringify({ data: { status: "success", customer_reference: key, phone_numbers: [{ id: order.id, phone_number: order.phone_number }] } }),
        );
      }
      if (req.url.startsWith("/v2/number_orders?")) {
        const key = new URL(req.url, "http://telnyx.test").searchParams.get("filter[customer_reference]");
        const order = orders.get(key);
        const treffer = order ? [{ id: order.id, status: "success", customer_reference: key, phone_numbers: [{ phone_number: order.phone_number, status: "success" }] }] : [];
        return res.end(JSON.stringify({ data: treffer }));
      }
      if (req.url.startsWith("/v2/phone_numbers?"))
        return res.end(JSON.stringify({ data: [{ id: PROVIDER_NUMBER_ID, phone_number: ORDERED_E164 }] }));
      res.end(JSON.stringify({ data: {} }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    orderCreations,
    orderPosts,
    close: () => new Promise((r) => server.close(r)),
  };
}

async function startStripeHoldCaptureMock() {
  const intents = new Map();
  const captured = new Set();
  let seq = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      const cap = req.url.match(/^\/v1\/payment_intents\/([^/]+)\/capture$/);
      if (cap) {
        captured.add(cap[1]);
        return res.end(JSON.stringify({ id: cap[1], status: "succeeded" }));
      }
      if (req.url === "/v1/payment_intents" && req.method === "POST") {
        const key = req.headers["idempotency-key"];
        if (key && intents.has(key)) return res.end(JSON.stringify({ id: intents.get(key) }));
        const id = `pi_${++seq}`;
        if (key) intents.set(key, id);
        return res.end(JSON.stringify({ id }));
      }
      res.end(JSON.stringify({}));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    intents,
    captured,
    close: () => new Promise((r) => server.close(r)),
  };
}

function seedStuck(jobOverrides = {}) {
  const s = {};
  s.tenants = [
    {
      id: "t_user1",
      status: TENANT_STATUS.ACTIVE,
      kycLevel: KYC_LEVEL.ID_VERIFIED,
      firstName: "Uwe",
      ownerName: "Uwe Test",
      stripeCustomerId: "cus_1",
      stripePaymentMethodId: "pm_1",
      stripePaymentMethodType: ZAHLUNGSART_KARTE,
    },
  ];
  s.numbers = [
    {
      id: NUMBER_ID,
      tenantId: "t_user1",
      status: NUMBER_STATUS.PROVISIONING,
      e164: null,
      provider: PROVIDER.TELNYX,
      country: "DE",
      providerNumberId: null,
    },
  ];
  s.provisioningJobs = [
    {
      id: "job_x",
      numberId: NUMBER_ID,
      tenantId: "t_user1",
      kind: PROVISION_NUMBER_JOB,
      status: PROVISIONING_JOB_STATUS.QUEUED,
      idempotencyKey: PROVISION_KEY,
      attempts: 0,
      lastError: null,
      createdAt: new Date().toISOString(),
      ...jobOverrides,
    },
  ];
  return s;
}

const PAY_ENV = {
  PROVISIONING_ENABLED: "true",
  PROVISIONING_COUNTRY: "DE",
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_test",
  NUMBER_SETUP_FEE_CENTS: "100",
  TELNYX_API_KEY: "KEYtest",
  TELNYX_CONNECTION_ID: "conn_1",
  ...PLAN_PRICE_BOOT_ENV,
};

async function nummerMitStatus(srv, id, status) {
  const num = (await srv.leseSpeicher()).numbers.find((n) => n.id === id);
  return num && num.status === status ? num : null;
}

async function auftragMitStatus(srv, id, status) {
  const job = (await srv.leseSpeicher()).provisioningJobs.find((j) => j.id === id);
  return job && job.status === status ? job : null;
}

const ohneHaltWegenZustand = (srv, bedingung) => () => {
  assert.doesNotMatch(srv.stdout, HOLD_WEGEN_ZUSTAND, "der Boot-Abgleich haelt eine Nummer nicht wegen des Zustands provisioning");
  return bedingung();
};

const settle = () => new Promise((r) => setTimeout(r, 400));

test("scharf (maxAge=1h, PAYMENT): junge haengende Nummer -> active, die Vor-Order wird ueber die Kundenreferenz uebernommen, ohne Reservierung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telnyx = await startTelnyxOrderIdempotentMock({ seedPreOrder: true });
  const stripe = await startStripeHoldCaptureMock();
  const srv = await starteHermesAufTestdatenbank({
    seed: seedStuck(),
    env: {
      ...PAY_ENV,
      PROVISIONING_REDRIVE_MAX_AGE_MS: String(ONE_HOUR_MS),
      TELNYX_API_BASE: telnyx.url,
      STRIPE_API_BASE: stripe.url,
    },
  });
  try {
    const num = await srv.warteBis(t, ohneHaltWegenZustand(srv, () => nummerMitStatus(srv, NUMBER_ID, "active")));
    await srv.warteBis(t, () => auftragMitStatus(srv, "job_x", "done"));
    assert.equal(num.status, "active");
    assert.equal(num.e164, ORDERED_E164);
    assert.equal(num.providerNumberId, PROVIDER_NUMBER_ID);
    assert.equal(telnyx.orderCreations[ORDER_KEY], 1, "genau EINE effektive Order fuer den Key");
    assert.equal(Object.keys(telnyx.orderCreations).length, 1, "keine zweite (neue-numberId-)Order");
    assert.equal(telnyx.orderPosts.length, 0, "die Vor-Order der Kundenreferenz wird uebernommen, kein weiterer Order-POST");
    assert.equal(stripe.intents.size, 0, "der Nummernkauf reserviert nichts");
    assert.equal(stripe.captured.size, 0, "der Nummernkauf bucht nichts ab");
    assert.equal((await srv.leseSpeicher()).provisioningJobs.find((j) => j.id === "job_x").status, "done");
  } finally {
    await srv.stop();
    await telnyx.close();
    await stripe.close();
  }
});

test("Observe-Only (maxAge=0): stuck bleibt 'provisioning', hold-Log, KEIN Kauf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telnyx = await startTelnyxOrderIdempotentMock();
  const stripe = await startStripeHoldCaptureMock();
  const srv = await starteHermesAufTestdatenbank({
    seed: seedStuck(),
    env: {
      ...PAY_ENV,
      PROVISIONING_REDRIVE_MAX_AGE_MS: "0",
      TELNYX_API_BASE: telnyx.url,
      STRIPE_API_BASE: stripe.url,
    },
  });
  try {
    await srv.warteBis(t, ohneHaltWegenZustand(srv, () => HOLD_ZU_ALT.test(srv.stdout)));
    assert.equal((await srv.leseSpeicher()).numbers.find((n) => n.id === NUMBER_ID).status, "provisioning");
    assert.equal(telnyx.orderPosts.length, 0, "keine Order");
    assert.equal(stripe.captured.size, 0, "kein Capture");
    assert.match(srv.stdout, /\[provision-reconcile\] hold .*grund=too_old/);
  } finally {
    await srv.stop();
    await telnyx.close();
    await stripe.close();
  }
});

test("createdAt zu alt (> maxAge): stuck bleibt 'provisioning', hold-Log, KEIN Kauf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telnyx = await startTelnyxOrderIdempotentMock();
  const stripe = await startStripeHoldCaptureMock();
  const srv = await starteHermesAufTestdatenbank({
    seed: seedStuck({ createdAt: new Date(Date.now() - 2 * ONE_HOUR_MS).toISOString() }),
    env: {
      ...PAY_ENV,
      PROVISIONING_REDRIVE_MAX_AGE_MS: String(ONE_HOUR_MS),
      TELNYX_API_BASE: telnyx.url,
      STRIPE_API_BASE: stripe.url,
    },
  });
  try {
    await srv.warteBis(t, ohneHaltWegenZustand(srv, () => HOLD_ZU_ALT.test(srv.stdout)));
    assert.equal((await srv.leseSpeicher()).numbers.find((n) => n.id === NUMBER_ID).status, "provisioning");
    assert.equal(telnyx.orderPosts.length, 0);
    assert.equal(stripe.captured.size, 0);
    assert.match(srv.stdout, /\[provision-reconcile\] hold .*grund=too_old/);
  } finally {
    await srv.stop();
    await telnyx.close();
    await stripe.close();
  }
});

test("close-Korb: Nummer bereits 'active' -> Job wird 'done', KEIN Provider-Call", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telnyx = await startTelnyxOrderIdempotentMock();
  const stripe = await startStripeHoldCaptureMock();
  const seed = seedStuck();
  seed.numbers[0].status = NUMBER_STATUS.ACTIVE;
  seed.numbers[0].e164 = ORDERED_E164;
  const srv = await starteHermesAufTestdatenbank({
    seed,
    env: {
      ...PAY_ENV,
      PROVISIONING_REDRIVE_MAX_AGE_MS: String(ONE_HOUR_MS),
      TELNYX_API_BASE: telnyx.url,
      STRIPE_API_BASE: stripe.url,
    },
  });
  try {
    const job = await srv.warteBis(t, () => auftragMitStatus(srv, "job_x", "done"));
    assert.equal(job.status, "done", "gegenstandsloser Job wird geschlossen statt nachgekauft");
    assert.equal((await srv.leseSpeicher()).numbers.find((n) => n.id === NUMBER_ID).status, "active");
    assert.equal(telnyx.orderPosts.length, 0, "kein Nachkauf fuer eine bereits aktive Nummer");
    assert.equal(stripe.captured.size, 0, "kein Doppel-Capture fuer eine bereits aktive Nummer");
  } finally {
    await srv.stop();
    await telnyx.close();
    await stripe.close();
  }
});

test("Dry-Run (PROVISIONING_ENABLED=false): Sweep No-op, KEIN Provider-Call", async () => {
  const telnyx = await startTelnyxOrderIdempotentMock();
  const stripe = await startStripeHoldCaptureMock();
  const srv = await starteHermesAufTestdatenbank({
    seed: seedStuck(),
    env: {
      ...PAY_ENV,
      PROVISIONING_ENABLED: "false",
      PROVISIONING_REDRIVE_MAX_AGE_MS: String(ONE_HOUR_MS),
      TELNYX_API_BASE: telnyx.url,
      STRIPE_API_BASE: stripe.url,
    },
  });
  try {
    await settle();
    assert.equal((await srv.leseSpeicher()).numbers.find((n) => n.id === NUMBER_ID).status, "provisioning");
    assert.equal(telnyx.orderPosts.length, 0);
    assert.equal(stripe.captured.size, 0);
  } finally {
    await srv.stop();
    await telnyx.close();
    await stripe.close();
  }
});
