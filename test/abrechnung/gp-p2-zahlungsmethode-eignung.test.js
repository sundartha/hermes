import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { stripeBilling } from "../../src/billing/stripe.ts";
import {
  bindCardFromSession,
  startCheckoutWithStaleCustomerHeal,
} from "../../src/billing/card-setup.ts";
import { CustomerMissingError } from "../../src/billing/errors.ts";
import { provisionNumber } from "../../src/onboarding.ts";
import { fakeBilling, fakeProvisioner, makeStripeStub } from "../helpers.js";
import { makePgTestStore } from "../pg-helpers.js";
import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import {
  makeDefaultState,
  registerTenant,
  requestNumber,
  setTenantStripe,
  findNumber,
} from "../../src/store/state-ops.js";
import { makePgStore } from "../../src/store/pg.js";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";

const SECRET = "sk_test_gpp2";
const withStripeStub = makeStripeStub(config, SECRET);
const okJson = (body) => ({ ok: true, status: 200, json: async () => body });

test("GP-P2: getCheckoutSessionResult, unexpandierte Bestandsform -> Id bleibt, Typ null, KEIN Wurf", async () => {
  const result = await withStripeStub(
    async () => okJson({ customer: "cus_1", setup_intent: { payment_method: "pm_1" } }),
    () => stripeBilling.getCheckoutSessionResult("cs_1"),
  );
  assert.deepEqual(result, {
    customerId: "cus_1",
    paymentMethodId: "pm_1",
    paymentMethodType: null,
  });
});

test("GP-P2: getCheckoutSessionResult, expandiertes payment_method -> Id aus dem Objekt, Typ mitgeliefert", async () => {
  const result = await withStripeStub(
    async () =>
      okJson({ customer: "cus_1", setup_intent: { payment_method: { id: "pm_x", type: "card" } } }),
    () => stripeBilling.getCheckoutSessionResult("cs_1"),
  );
  assert.equal(result.paymentMethodId, "pm_x");
  assert.equal(result.paymentMethodType, "card");
});

test("GP-P2: getCheckoutSessionResult expandiert setup_intent UND dessen payment_method", async () => {
  let captured;
  await withStripeStub(
    async (url) => {
      captured = url;
      return okJson({
        customer: "cus_1",
        setup_intent: { payment_method: { id: "pm_x", type: "card" } },
      });
    },
    () => stripeBilling.getCheckoutSessionResult("cs_1"),
  );
  assert.ok(captured.includes("expand[]=setup_intent"), "Bestands-Expand bleibt");
  assert.ok(
    captured.includes("expand[]=setup_intent.payment_method"),
    "ohne die zweite Ebene traegt die Antwort den Typ gar nicht",
  );
});

test("GP-P2: getSubscriptionCheckoutResult liefert den Typ nur aus der expandierten Objektform", async () => {
  const subMit = {
    id: "sub_1",
    default_payment_method: { id: "pm_b", type: "link" },
    items: { data: [{ current_period_start: 1, current_period_end: 2 }] },
    metadata: { plan_slug: "starter" },
  };
  const mit = await withStripeStub(
    async () => okJson({ customer: "cus_1", subscription: subMit }),
    () => stripeBilling.getSubscriptionCheckoutResult("cs_sub_1"),
  );
  assert.equal(mit.paymentMethodType, "link", "der Typ des Vorfalls wird sichtbar gemacht");

  const ohne = await withStripeStub(
    async () =>
      okJson({
        customer: "cus_1",
        subscription: { ...subMit, default_payment_method: "pm_string" },
      }),
    () => stripeBilling.getSubscriptionCheckoutResult("cs_sub_1"),
  );
  assert.equal(ohne.paymentMethodType, null, "unexpandierter String traegt keinen Typ");
});

test("GP-P2: retrievePaymentMethodType liest GET /v1/payment_methods/<id> und gibt NUR den Enum heraus", async () => {
  let captured;
  const typ = await withStripeStub(
    async (url, opts) => {
      captured = { url, opts };
      return okJson({
        id: "pm_x",
        type: "card",
        billing_details: { email: "kunde@example.invalid", name: "Erika Mustermann" },
      });
    },
    () => stripeBilling.retrievePaymentMethodType("pm_x"),
  );
  assert.ok(captured.url.endsWith("/v1/payment_methods/pm_x"), "rein lesender Pfad");
  assert.equal(captured.opts.method, "GET");
  assert.equal(captured.opts.headers.Authorization, `Bearer ${SECRET}`);
  assert.equal(typ, "card", "es kommt der Enum heraus - und nur er");
  assert.doesNotMatch(String(typ), /example\.invalid|Mustermann/);
});

test("GP-P2: retrievePaymentMethodType, Antwort ohne type -> null (fail-closed, nie raten)", async () => {
  const typ = await withStripeStub(
    async () => okJson({ id: "pm_x" }),
    () => stripeBilling.retrievePaymentMethodType("pm_x"),
  );
  assert.equal(typ, null);
});

test("GP-P2: retrievePaymentMethodType, Nicht-2xx -> wirft mit Status, OHNE Schluessel in der Meldung", async () => {
  await withStripeStub(
    async () => ({ ok: false, status: 402, json: async () => ({}) }),
    async () => {
      await assert.rejects(
        () => stripeBilling.retrievePaymentMethodType("pm_x"),
        (err) => {
          assert.match(err.message, /HTTP 402/);
          assert.doesNotMatch(err.message, /sk_test|Bearer/);
          return true;
        },
      );
    },
  );
});

const TENANT = "t_gpp2";

function fakeStore({
  customerId = "cus_gpp2",
  paymentMethodId = null,
  paymentMethodType = null,
} = {}) {
  const state = {
    stripe: { customerId, paymentMethodId, paymentMethodType },
    subscription: { subscriptionId: null, planSlug: null, currentPeriodEnd: null },
  };
  return {
    state,
    tenantStripe: () => state.stripe,
    tenantSubscription: () => state.subscription,
    setTenantStripe: (_t, patch) => Object.assign(state.stripe, patch),
    setTenantSubscription: (_t, patch) => Object.assign(state.subscription, patch),
    setKycLevel: () => {},
    setProfile: () => ({ profile: {}, changed: [] }),
    clearSuspendedAt: () => {},
    clearBillingHold: () => {},
    billingHoldActive: () => null,
    stampBudgetPeriod: () => false,
    ensureTenant: async () => {},
  };
}

test("GP-P2: bindCardFromSession schreibt den Typ - und ueberschreibt einen alten Typ mit null statt ihn stehen zu lassen", async () => {
  const store = fakeStore({ paymentMethodId: "pm_alt", paymentMethodType: "card" });
  const billing = {
    getCheckoutSessionResult: async () => ({
      customerId: "cus_gpp2",
      paymentMethodId: "pm_neu",
      paymentMethodType: null,
    }),
  };
  await bindCardFromSession({ store, billing, tenant: TENANT, sessionId: "cs_1" });
  assert.equal(store.state.stripe.paymentMethodId, "pm_neu");
  assert.equal(store.state.stripe.paymentMethodType, null, "kein staler Typ ueberlebt");

  const store2 = fakeStore();
  await bindCardFromSession({
    store: store2,
    billing: {
      getCheckoutSessionResult: async () => ({
        customerId: "cus_gpp2",
        paymentMethodId: "pm_neu",
        paymentMethodType: "card",
      }),
    },
    tenant: TENANT,
    sessionId: "cs_1",
  });
  assert.equal(store2.state.stripe.paymentMethodType, "card");
});

const RACE_ABOS = Object.freeze([stripeAbo({ id: "sub_r", zahlungsart: "pm_r" })]);

async function abgleichMitKarte({ stripeOnFile, retrieve }) {
  const { store } = await makePgTestStore();
  store.bootstrapTenant("+493055500977", "t_r");
  store.setTenantStripe("t_r", stripeOnFile);
  const calls = { retrieve: [] };
  await abgleichMitAbos({
    tenant: "t_r",
    store,
    abos: RACE_ABOS,
    billing: {
      retrievePaymentMethodType: async (id) => {
        calls.retrieve.push(id);
        return retrieve();
      },
    },
  });
  return { calls, gebunden: store.tenantStripe("t_r") };
}

test("GP-P2: Abgleich-Bindung schlaegt den Typ genau einmal nach und schreibt ihn mit", async () => {
  const { calls, gebunden } = await abgleichMitKarte({
    stripeOnFile: { customerId: "cus_r", paymentMethodId: null, paymentMethodType: null },
    retrieve: () => "card",
  });
  assert.equal(gebunden.paymentMethodId, "pm_r");
  assert.equal(gebunden.paymentMethodType, "card");
  assert.deepEqual(calls.retrieve, ["pm_r"], "genau ein lesender Anbieter-Aufruf");
});

test("GP-P2: scheitert der Nachschlag, entsteht die Bindung trotzdem - mit unbekanntem Typ, ohne Wurf", async () => {
  const { gebunden } = await abgleichMitKarte({
    stripeOnFile: { customerId: "cus_r", paymentMethodId: null, paymentMethodType: null },
    retrieve: () => {
      throw new Error("Stripe getPaymentMethod fehlgeschlagen: HTTP 500");
    },
  });
  assert.equal(gebunden.paymentMethodId, "pm_r");
  assert.equal(gebunden.paymentMethodType, null);
});

test("GP-P2: Mandant MIT Karte -> weder Nachschlag noch Schreibung (der Aufruf haengt hinter den Bestandsbedingungen)", async () => {
  const { calls, gebunden } = await abgleichMitKarte({
    stripeOnFile: { customerId: "cus_r", paymentMethodId: "pm_bestand", paymentMethodType: "card" },
    retrieve: () => assert.fail("kein Anbieter-Aufruf fuer einen Mandanten mit Karte"),
  });
  assert.equal(gebunden.paymentMethodId, "pm_bestand");
  assert.equal(gebunden.paymentMethodType, "card");
  assert.equal(calls.retrieve.length, 0);
});

test("GP-P2: der Stale-Customer-Heal loescht auch den Typ (sonst bescheinigt er der naechsten Methode Eignung)", async () => {
  const store = fakeStore({ paymentMethodId: "pm_stale", paymentMethodType: "card" });
  store.state.stripe.customerId = "cus_stale";
  await startCheckoutWithStaleCustomerHeal(
    {
      store,
      billing: { createCustomer: async () => ({ customerId: "cus_fresh" }) },
      tenant: TENANT,
      retryDelayMs: 0,
    },
    async (customerId) => {
      if (customerId === "cus_stale") throw new CustomerMissingError("resource_missing");
      return { url: "ok" };
    },
  );
  assert.equal(store.state.stripe.paymentMethodId, null);
  assert.equal(store.state.stripe.paymentMethodType, null);
});

test("GP-P2: der Typ ueberlebt Flush und frische Hydrierung (Schema + flushTenants + rowToTenant)", async () => {
  const { store, db } = await makePgTestStore();
  const zustand = store.load();
  registerTenant(zustand, TENANT);
  setTenantStripe(zustand, TENANT, {
    customerId: "cus_rt",
    paymentMethodId: "pm_rt",
    paymentMethodType: "card",
  });
  await store.save();

  const runner = {
    withClient: (fn) =>
      fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
  };
  const frisch = makePgStore(runner);
  await frisch.init();
  assert.deepEqual(frisch.tenantStripe(TENANT), {
    customerId: "cus_rt",
    paymentMethodId: "pm_rt",
    paymentMethodType: "card",
  });
});

const CAPS = { maxNumbers: 5, maxNumbersPerTenant: 1 };
const ARGS = { countryCode: "US", connectionId: "conn_1" };
const ZAHLUNGSARTEN = ["card", "klarna", "link", "xyz_wallet", null];

function tenantMitZahlungsmethode(zustand, { id, paymentMethodType }) {
  registerTenant(zustand, id);
  setTenantStripe(zustand, id, {
    customerId: `cus_${id}`,
    paymentMethodId: `pm_${id}`,
    paymentMethodType,
  });
  return requestNumber(zustand, { tenantId: id, ...CAPS }).wert.number;
}

async function provisioniere({ zustand, number, billing, prov }) {
  const ausgang = await provisionNumber(zustand, { provisioner: prov, billing }, { numberId: number.id, ...ARGS }).catch((fehler) => fehler);
  return { ausgang, status: findNumber(zustand, number.id).status };
}

for (const paymentMethodType of ZAHLUNGSARTEN) {
  test(`GP-P2: Zahlungsart ${String(paymentMethodType)} kauft die Nummer ohne Geld-Aufruf, Nummer ACTIVE`, async () => {
    const zustand = makeDefaultState();
    const number = tenantMitZahlungsmethode(zustand, { id: `t_${String(paymentMethodType)}`, paymentMethodType });
    const billing = fakeBilling();
    const prov = fakeProvisioner();

    const { ausgang, status } = await provisioniere({ zustand, number, billing, prov });

    assert.equal(status, NUMBER_STATUS.ACTIVE, `Zahlungsart ${String(paymentMethodType)} bekommt eine aktive Nummer (${String(ausgang?.message)})`);
    assert.deepEqual(billing.log, [], "der Nummernkauf reserviert und bucht nichts");
    assert.equal(prov.orderCalls.length, 1, "genau eine Bestellung");
  });
}

test("GP-P2: ohne hinterlegtes Zahlungsmittel kauft der Nummernkauf trotzdem, Nummer ACTIVE", async () => {
  const zustand = makeDefaultState();
  registerTenant(zustand, "t_ohne");
  setTenantStripe(zustand, "t_ohne", { customerId: "cus_ohne", paymentMethodId: null });
  const number = requestNumber(zustand, { tenantId: "t_ohne", ...CAPS }).wert.number;
  const billing = fakeBilling();

  const { ausgang, status } = await provisioniere({ zustand, number, billing, prov: fakeProvisioner() });

  assert.equal(status, NUMBER_STATUS.ACTIVE, `die Nummer haengt nicht an einer hinterlegten Karte (${String(ausgang?.message)})`);
  assert.deepEqual(billing.log, []);
});
