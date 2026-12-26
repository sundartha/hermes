import test from "node:test";
import assert from "node:assert/strict";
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

test("Ein fehlgeschlagenes Nummern-Provisioning (tenant_cap) aktiviert den Tenant nicht (GAP-04, gefixt in P4)", async (t) => {
  const store = await speicherMitKunde("t_gap04", "starter");
  const accounts = fakeAccounts();

  const antwort = await bezahltMitTarif(t, {
    store,
    accounts,
    provision: async () => ({ ok: false, fehler: "tenant_cap" }),
    tenant: "t_gap04",
  });

  assert.equal(antwort.statusCode, HTTP_OK, "die bezahlte Meldung wird angenommen, auch wenn das Provisioning scheitert");
  assert.deepEqual(antwort.body, { received: true });
  assert.ok(
    await store.kycReached("t_gap04", KYC_OUTBOUND_MIN),
    "Vorbedingung: KYC wurde angehoben (activation.js setzt es unbedingt, vor dem geklaerten Ergebnis)",
  );
  assert.deepEqual(
    accounts.calls.setStatus,
    [],
    "SOLL: OHNE geklaertes Provisioning darf der Tenant NICHT auf 'active' gesetzt werden; " +
      `heute tatsaechlich gesetzt: ${JSON.stringify(accounts.calls.setStatus)}`,
  );
});
