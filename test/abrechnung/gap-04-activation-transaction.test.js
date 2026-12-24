import test from "node:test";
import assert from "node:assert/strict";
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

function storeOn(s) {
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
  };
}

function fakeAccounts() {
  const calls = { setStatus: [] };
  return { calls, setStatus: async (t, st) => calls.setStatus.push([t, st]) };
}

test("Ein fehlgeschlagenes Nummern-Provisioning (global_cap) aktiviert den Tenant nicht (GAP-04, gefixt in P4)", async (t) => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_gap04", {});
  setTenantSubscription(s, "t_gap04", { planSlug: "starter" });
  const accounts = fakeAccounts();

  const antwort = await bezahltMitTarif(t, {
    store: storeOn(s),
    accounts,
    provision: async () => ({ ok: false, fehler: "global_cap" }),
    tenant: "t_gap04",
  });

  assert.equal(antwort.statusCode, HTTP_OK, "die bezahlte Meldung wird angenommen, auch wenn das Provisioning scheitert");
  assert.deepEqual(antwort.body, { received: true });
  assert.ok(
    kycReached(s, "t_gap04", KYC_OUTBOUND_MIN),
    "Vorbedingung: KYC wurde angehoben (activation.js setzt es unbedingt, vor dem geklaerten Ergebnis)",
  );
  assert.deepEqual(
    accounts.calls.setStatus,
    [],
    "SOLL: OHNE geklaertes Provisioning darf der Tenant NICHT auf 'active' gesetzt werden; " +
      `heute tatsaechlich gesetzt: ${JSON.stringify(accounts.calls.setStatus)}`,
  );
});
