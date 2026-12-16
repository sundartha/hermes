import test from "node:test";
import assert from "node:assert/strict";
import { activatePaidTenant, profileAuditDetail } from "../../src/billing/activation.ts";
import {
  makeDefaultState,
  registerTenant,
  setTenantSubscription,
  setProfile,
  tenantSubscription,
  setKycLevel,
  kycReached,
  clearSuspendedAt,
  stampBudgetPeriod,
  tenantExists,
} from "../../src/store/state-ops.js";
import { sanitizeProfile } from "../../src/begriffe/profil.ts";
import { KYC_OUTBOUND_MIN } from "../../src/begriffe/mandant.ts";
import { planProfileFor } from "../../src/plans.ts";
import { makePgTestStore } from "../pg-helpers.js";
import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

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
    stampBudgetPeriod: (t, iso) => stampBudgetPeriod(s, t, iso).changed,
    clearBillingHold: async () => {},
    ensureTenant: async () => {},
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

test("activatePaidTenant provisioniert das Tier-Profil auf die tenantId (alle 8 Felder)", async () => {
  const s = makeDefaultState();
  registerTenant(s, "t_a", {});
  setTenantSubscription(s, "t_a", { planSlug: "starter" });
  const acc = fakeAccounts();
  const r = await activatePaidTenant({
    store: storeOn(s),
    accounts: acc,
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    tenant: "t_a",
  });

  assert.deepEqual(s.profiles["t_a"], planProfileFor("starter"));
  assert.equal(s.profiles["t_a"].maxCallsPerHour, null);
  assert.deepEqual(r.profile, { provisioned: true, reason: null, keys: 8 });
  assert.deepEqual(acc.calls.setStatus, [["t_a", "active"]]);
  assert.equal(kycReached(s, "t_a", KYC_OUTBOUND_MIN), true);
});

test("vorbestehendes unrestricted=true + allowedNumbers -> nach Aktivierung false/[]", async () => {
  const s = makeDefaultState();
  registerTenant(s, "t_a", {});
  setTenantSubscription(s, "t_a", { planSlug: "business" });
  s.profiles["t_a"] = { unrestricted: true, allowedNumbers: ["+491701234567"], maxCallsPerHour: 99 };
  await activatePaidTenant({
    store: storeOn(s),
    accounts: fakeAccounts(),
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    tenant: "t_a",
  });
  assert.equal(s.profiles["t_a"].unrestricted, false);
  assert.deepEqual(s.profiles["t_a"].allowedNumbers, []);
  assert.equal(s.profiles["t_a"].maxCallsPerHour, null);
});

test("kein/unbekannter planSlug -> SKIP no_plan, kein undefined-Profil", async () => {
  const s = makeDefaultState();
  registerTenant(s, "t_a", {});
  const r = await activatePaidTenant({
    store: storeOn(s),
    accounts: fakeAccounts(),
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    tenant: "t_a",
  });
  assert.equal(r.profile.reason, "no_plan");
  assert.equal(Object.keys(s.profiles).length, 0);
});

test("Webhook-ACTIVATE mit plan_slug provisioniert identisch (auf die tenantId)", async () => {
  const { store } = await makePgTestStore();
  registerTenant(store.load(), "t_a", {});
  await abgleichMitAbos({ tenant: "t_a", store, abos: [stripeAbo({ id: "sub_1", tarif: "business" })], accounts: fakeAccounts() });
  assert.deepEqual(store.load().profiles["t_a"], planProfileFor("business"));
});
