import test from "node:test";
import assert from "node:assert/strict";
import { PROVISION_REASON, provisionCleared } from "../../src/billing/provision-outcome.ts";
import {
  makeDefaultState,
  registerTenant,
  tenantSubscription,
  setTenantSubscription,
  setKycLevel,
  kycReached,
  clearSuspendedAt,
} from "../../src/store/state-ops.js";
import { KYC_OUTBOUND_MIN } from "../../src/begriffe/mandant.ts";
import { bezahltMitTarif } from "../helpers/stripe-meldung-an-route.js";
import { kundenmailImSpeicher } from "../helpers/kundenmail-im-speicher.js";

const HTTP_OK = 200;

function storeOn(s, { ensureTenantCalls = [] } = {}) {
  return {
    ...kundenmailImSpeicher(),
    setKycLevel: (t, l) => setKycLevel(s, t, l),
    tenantSubscription: (t) => tenantSubscription(s, t),
    setProfile: async () => ({ changed: [] }),
    findTenantBySubscription: () => null,
    setTenantSubscription: (t, p) => setTenantSubscription(s, t, p),
    clearSuspendedAt: (t) => clearSuspendedAt(s, t),
    billingHoldActive: () => null,
    stampBudgetPeriod: () => false,
    clearBillingHold: async () => {},
    ensureTenant: async (t) => {
      ensureTenantCalls.push(t);
      return true;
    },
  };
}

function fakeAccounts() {
  const calls = { setStatus: [] };
  return { calls, setStatus: async (t, st) => calls.setStatus.push([t, st]) };
}

async function runActivation(t, reason) {
  const s = makeDefaultState();
  registerTenant(s, "t_order", {});
  setTenantSubscription(s, "t_order", { planSlug: "starter" });
  const accounts = fakeAccounts();
  const ensureTenantCalls = [];
  const antwort = await bezahltMitTarif(t, {
    store: storeOn(s, { ensureTenantCalls }),
    accounts,
    provision: async () => (reason == null ? { ok: false, fehler: reason } : { ok: true, wert: { reason } }),
    tenant: "t_order",
  });
  assert.equal(antwort.statusCode, HTTP_OK, "die bezahlte Meldung wird angenommen, auch wenn das Provisioning nicht geklaert ist");
  assert.deepEqual(antwort.body, { received: true });
  assert.ok(kycReached(s, "t_order", KYC_OUTBOUND_MIN), "die Aktivierung lief (KYC gesetzt), bevor ueber die Freischaltung entschieden wurde");
  const r = { activated: accounts.calls.setStatus.some(([tenant, status]) => tenant === "t_order" && status === "active") };
  return { s, accounts, ensureTenantCalls, r };
}

for (const reason of Object.values(PROVISION_REASON)) {
  const cleared = provisionCleared({ ok: true, wert: { reason } });
  test(`Grund '${reason}' -> ${cleared ? "aktiviert" : "aktiviert NICHT"}`, async (t) => {
    const { accounts, r } = await runActivation(t, reason);
    assert.equal(r.activated, cleared);
    assert.deepEqual(accounts.calls.setStatus, cleared ? [["t_order", "active"]] : []);
  });
}

test("unbekannter Grund -> NICHT geklaert, aktiviert nicht (fail-closed, nie raten)", async (t) => {
  const { accounts, r } = await runActivation(t, "ein_frei_erfundener_grund");
  assert.equal(r.activated, false);
  assert.deepEqual(accounts.calls.setStatus, []);
});

test("already_provisioned aktiviert (Reaktivierungs-Regression: ein wieder zahlender, gesperrter Kunde bleibt nicht haengen)", async (t) => {
  const { accounts, r } = await runActivation(t, PROVISION_REASON.ALREADY_PROVISIONED);
  assert.equal(r.activated, true);
  assert.deepEqual(accounts.calls.setStatus, [["t_order", "active"]]);
});

test("KYC wird in JEDEM Fall gesetzt (Erfolg und Fehlschlag)", async (t) => {
  const s = makeDefaultState();
  registerTenant(s, "t_kyc_fail", {});
  setTenantSubscription(s, "t_kyc_fail", { planSlug: "starter" });
  const antwort = await bezahltMitTarif(t, {
    store: storeOn(s),
    accounts: fakeAccounts(),
    provision: async () => ({ ok: false, fehler: PROVISION_REASON.PERSIST_ERROR }),
    tenant: "t_kyc_fail",
  });
  assert.equal(antwort.statusCode, HTTP_OK);
  assert.deepEqual(antwort.body, { received: true });
  assert.ok(kycReached(s, "t_kyc_fail", KYC_OUTBOUND_MIN));
});

test("Spiegel-Nachzug: im Erfolgsfall laedt die Aktivierung den Kunden nach der Freischaltung noch einmal, bei Fehlschlag nicht", async (t) => {
  const { ensureTenantCalls: failCalls } = await runActivation(t, null);
  const { ensureTenantCalls: okCalls } = await runActivation(t, PROVISION_REASON.QUEUED);

  assert.equal(okCalls.length, failCalls.length + 1, "genau ein zusaetzliches ensureTenant im Erfolgsfall");
});
