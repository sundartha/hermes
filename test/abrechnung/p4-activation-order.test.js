import test from "node:test";
import assert from "node:assert/strict";
import { PROVISION_REASON } from "../../src/billing/provision-outcome.ts";
import { KYC_OUTBOUND_MIN } from "../../src/begriffe/mandant.ts";
import { bezahltMitTarif } from "../helpers/stripe-meldung-an-route.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const HTTP_OK = 200;

async function speicherMitKunde(tenant, stripePlanSlug = null) {
  const { store } = await makePgTestStore();
  await legeMandantAn(store, tenant, { stripeCustomerId: `cus_${tenant}`, stripePlanSlug });
  return store;
}

function fakeAccounts() {
  const calls = { setStatus: [] };
  return { calls, setStatus: async (t, st) => calls.setStatus.push([t, st]) };
}

async function runActivation(t, ergebnis) {
  const store = await speicherMitKunde("t_order", "starter");
  const accounts = fakeAccounts();
  const antwort = await bezahltMitTarif(t, {
    store,
    accounts,
    provision: async () => ergebnis,
    tenant: "t_order",
  });
  assert.equal(antwort.statusCode, HTTP_OK, "die bezahlte Meldung wird angenommen, auch wenn das Provisioning nicht geklaert ist");
  assert.deepEqual(antwort.body, { received: true });
  assert.ok(await store.kycReached("t_order", KYC_OUTBOUND_MIN), "die Aktivierung lief (KYC gesetzt), bevor ueber die Freischaltung entschieden wurde");
  const r = { activated: accounts.calls.setStatus.some(([tenant, status]) => tenant === "t_order" && status === "active") };
  return { accounts, r };
}

const AKTIVIERT = [["t_order", "active"]];
const NICHT_AKTIVIERT = [];

for (const { grund, ergebnis, statuswechsel } of [
  { grund: "queued", ergebnis: { ok: true, wert: { reason: "queued" } }, statuswechsel: AKTIVIERT },
  { grund: "redrive", ergebnis: { ok: true, wert: { reason: "redrive" } }, statuswechsel: AKTIVIERT },
  { grund: "dry_run", ergebnis: { ok: true, wert: { reason: "dry_run" } }, statuswechsel: AKTIVIERT },
  { grund: "already_provisioned", ergebnis: { ok: true, wert: { reason: "already_provisioned" } }, statuswechsel: AKTIVIERT },
  { grund: "tenant_cap", ergebnis: { ok: false, fehler: "tenant_cap" }, statuswechsel: NICHT_AKTIVIERT },
  { grund: "persist_error", ergebnis: { ok: false, fehler: "persist_error" }, statuswechsel: NICHT_AKTIVIERT },
]) {
  test(`Der Nummernkauf eines zahlenden Kunden endet mit '${grund}': der Kunde wird ${statuswechsel === AKTIVIERT ? "aktiviert" : "nicht aktiviert"}`, async (t) => {
    const { accounts } = await runActivation(t, ergebnis);
    assert.deepEqual(accounts.calls.setStatus, statuswechsel);
  });
}

test("unbekannter Grund -> NICHT geklaert, aktiviert nicht (fail-closed, nie raten)", async (t) => {
  const { accounts, r } = await runActivation(t, { ok: true, wert: { reason: "ein_frei_erfundener_grund" } });
  assert.equal(r.activated, false);
  assert.deepEqual(accounts.calls.setStatus, []);
});

test("already_provisioned aktiviert (Reaktivierungs-Regression: ein wieder zahlender, gesperrter Kunde bleibt nicht haengen)", async (t) => {
  const { accounts, r } = await runActivation(t, { ok: false, fehler: PROVISION_REASON.ALREADY_PROVISIONED });
  assert.equal(r.activated, true);
  assert.deepEqual(accounts.calls.setStatus, [["t_order", "active"]]);
});

test("KYC wird in JEDEM Fall gesetzt (Erfolg und Fehlschlag)", async (t) => {
  const store = await speicherMitKunde("t_kyc_fail", "starter");
  const antwort = await bezahltMitTarif(t, {
    store,
    accounts: fakeAccounts(),
    provision: async () => ({ ok: false, fehler: PROVISION_REASON.PERSIST_ERROR }),
    tenant: "t_kyc_fail",
  });
  assert.equal(antwort.statusCode, HTTP_OK);
  assert.deepEqual(antwort.body, { received: true });
  assert.ok(await store.kycReached("t_kyc_fail", KYC_OUTBOUND_MIN));
});
