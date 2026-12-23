import test from "node:test";
import assert from "node:assert/strict";
import { profileAuditDetail } from "../../src/billing/eingang.ts";
import {
  makeDefaultState,
  registerTenant,
  setTenantSubscription,
  setProfile,
  tenantSubscription,
  setKycLevel,
  kycReached,
  clearSuspendedAt,
  tenantExists,
} from "../../src/store/state-ops.js";
import { sanitizeProfile } from "../../src/begriffe/profil.ts";
import { KYC_OUTBOUND_MIN } from "../../src/begriffe/mandant.ts";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { makePgTestStore } from "../pg-helpers.js";
import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import { bezahltMitTarif } from "../helpers/stripe-meldung-an-route.js";

const KEIN_PREIS_IM_KATALOG = "price_unbekannt";
const PROFIL_FELDER = 8;
const HTTP_OK = 200;

function storeOn(s) {
  return {
    setKycLevel: (t, l) => setKycLevel(s, t, l),
    tenantSubscription: (t) => tenantSubscription(s, t),
    setProfile: (key, patch) => setProfile(s, key, patch),
    findTenantBySubscription: () => null,
    tenantExists: (tenant) => tenantExists(s, tenant),
    setTenantSubscription: (t, p) => setTenantSubscription(s, t, p),
    clearSuspendedAt: (t) => clearSuspendedAt(s, t),
    billingHoldActive: () => null,
    stampBudgetPeriod: () => false,
    clearBillingHold: async () => {},
    ensureTenant: async () => true,
  };
}

function fakeAccounts() {
  const calls = { setStatus: [] };
  return {
    calls,
    setStatus: async (t, st) => calls.setStatus.push([t, st]),
  };
}

test("sanitizeProfile haelt maxCallsPerHour=null, droppt Nicht-Zahl", () => {
  assert.deepEqual(sanitizeProfile({ maxCallsPerHour: null }), { maxCallsPerHour: null });
  assert.deepEqual(sanitizeProfile({ maxCallsPerHour: 5 }), { maxCallsPerHour: 5 });
  assert.deepEqual(sanitizeProfile({ maxCallsPerHour: "viele" }), {});
});

test("profileAuditDetail mappt ok/skip/none auf das Audit-Fragment", () => {
  assert.equal(profileAuditDetail({ provisioned: true, keys: 6 }), "profile=ok:6");
  assert.equal(profileAuditDetail({ provisioned: false, reason: "no_plan" }), "profile=skip:no_plan");
  assert.equal(profileAuditDetail(undefined), "profile=none");
});

test("bezahlter Checkout provisioniert das Tier-Profil auf die tenantId (alle 8 Felder)", async (t) => {
  const s = makeDefaultState();
  registerTenant(s, "t_a", {});
  setTenantSubscription(s, "t_a", { planSlug: "starter" });
  const acc = fakeAccounts();
  const auditZeilen = [];
  const antwort = await bezahltMitTarif(t, {
    store: storeOn(s),
    accounts: acc,
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    audit: (aktion, _anfrage, detail) => auditZeilen.push([aktion, detail]),
    tenant: "t_a",
  });

  assert.equal(antwort.statusCode, HTTP_OK, "die bezahlte Meldung wird angenommen");

  assert.deepEqual(s.profiles["t_a"], planProfileFor("starter"));
  assert.equal(s.profiles["t_a"].maxCallsPerHour, null);
  assert.deepEqual(
    auditZeilen.filter(([aktion]) => aktion === "stripe_webhook_activate").map(([, detail]) => detail.split(" ")[1]),
    [`profile=ok:${PROFIL_FELDER}`],
  );
  assert.deepEqual(acc.calls.setStatus, [["t_a", "active"]]);
  assert.equal(kycReached(s, "t_a", KYC_OUTBOUND_MIN), true);
});

test("vorbestehendes unrestricted=true + allowedNumbers -> nach Aktivierung false/[]", async (t) => {
  const s = makeDefaultState();
  registerTenant(s, "t_a", {});
  setTenantSubscription(s, "t_a", { planSlug: "business" });
  s.profiles["t_a"] = { unrestricted: true, allowedNumbers: ["+491701234567"], maxCallsPerHour: 99 };
  await bezahltMitTarif(t, {
    store: storeOn(s),
    accounts: fakeAccounts(),
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    tarif: "business",
    tenant: "t_a",
  });
  assert.equal(s.profiles["t_a"].unrestricted, false);
  assert.deepEqual(s.profiles["t_a"].allowedNumbers, []);
  assert.equal(s.profiles["t_a"].maxCallsPerHour, null);
});

test("Preis ohne Tarif im Katalog -> Abgleich weiss nicht: Meldung angenommen, keine Aktivierung, kein Profil", async (t) => {
  const s = makeDefaultState();
  registerTenant(s, "t_a", {});
  const acc = fakeAccounts();
  const auditZeilen = [];
  const antwort = await bezahltMitTarif(t, {
    store: storeOn(s),
    accounts: acc,
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    audit: (aktion) => auditZeilen.push(aktion),
    preis: KEIN_PREIS_IM_KATALOG,
    tenant: "t_a",
  });
  assert.equal(antwort.statusCode, HTTP_OK, "die Meldung wird angenommen, auch wenn der Preis keinen Tarif hat");
  assert.deepEqual(antwort.body, { received: true });
  assert.deepEqual(auditZeilen.filter((aktion) => aktion === "stripe_webhook_activate"), [], "ohne Tarif keine Freischaltung");
  assert.deepEqual(acc.calls.setStatus, []);
  assert.equal(kycReached(s, "t_a", KYC_OUTBOUND_MIN), false, "ohne Tarif laeuft die Aktivierung nicht (kein KYC)");
  assert.equal(Object.keys(s.profiles).length, 0);
});

test("Webhook-ACTIVATE mit plan_slug provisioniert identisch (auf die tenantId)", async () => {
  const { store } = await makePgTestStore();
  registerTenant(store.load(), "t_a", {});
  store.save();
  await store.drainFlushes();
  await abgleichMitAbos({ tenant: "t_a", store, abos: [stripeAbo({ id: "sub_1", tarif: "business" })], accounts: fakeAccounts() });
  assert.deepEqual(store.load().profiles["t_a"], planProfileFor("business"));
});
