import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore } from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const SECRET = "u3-billing-web-secret-0123456789";
const SUB = "sub-u3";
const TENANT = "t_sub-u3";
const PERIOD_END = 1893456000;
const CONFIG = {
  paymentEnabled: true,
  publicUrl: "https://test.local",
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
};

function billingOhneTermin() {
  return {
    createSubscription: async () => ({ subscriptionId: "sub_new", currentPeriodEnd: PERIOD_END }),
  };
}

async function setup({ card = true, subscription, billing = billingOhneTermin() } = {}) {
  const { store, runner } = await makePgTestStore();
  const auditRows = [];
  const auditStore = { record: async (eintrag) => void auditRows.push(eintrag) };
  store.load().tenants.push({
    id: TENANT,
    status: "active",
    firstName: "Kunde",
    ownerName: "Kunde U3",
    idpSubject: SUB,
  });
  if (card) store.setTenantStripe(TENANT, { customerId: "cus_u3", paymentMethodId: "pm_u3" });
  if (subscription) store.setTenantSubscription(TENANT, subscription);
  const audits = [];
  const app = await starteSelfServiceApp({
    store,
    runner,
    secret: SECRET,
    sub: SUB,
    tenantId: TENANT,
    email: "u3@kunde.de",
    aktiv: true,
    audit: (action, req, detail) => audits.push({ action, detail }),
    config: withConfigNamespaces(CONFIG),
    billing,
    provision: async () => {},
    auditStore,
  });
  return { ...app, auditRows, audits };
}

async function post(s, path, body) {
  const headers = { Cookie: s.cookie };
  if (body) headers["Content-Type"] = "application/json";
  const res = await abrufMitFrist(`${s.base}${path}`, {
    method: "POST",
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.text() };
}
const subscribe = (s, plan) => post(s, "/api/self-service/billing/subscribe", { plan });

const eintraege = (s, action) => s.audits.filter((a) => a.action === action).map((a) => a.detail);

test("subscribe ohne Karte -> Ablehnung wird mit Grund auditiert", async () => {
  const s = await setup({ card: false });
  try {
    const res = await subscribe(s, "starter");
    assert.equal(res.status, 409);
    assert.deepEqual(eintraege(s, "self_service_subscribe_rejected"), [`tenant=${TENANT} reason=no_card`]);
    assert.deepEqual(eintraege(s, "self_service_subscribe"), []);
  } finally {
    await s.close();
  }
});

test("subscribe Erfolg -> Audit traegt Tenant, Plan, Profil- und Provisionierungsstatus", async () => {
  const s = await setup();
  try {
    const res = await subscribe(s, "starter");
    assert.equal(res.status, 200);
    const e = eintraege(s, "self_service_subscribe");
    assert.equal(e.length, 1);
    assert.match(e[0], new RegExp(`^tenant=${TENANT} plan=starter profile=\\S+ provision=\\S+$`));
    assert.deepEqual(eintraege(s, "self_service_subscribe_rejected"), []);
  } finally {
    await s.close();
  }
});
