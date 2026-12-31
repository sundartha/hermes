import test from "node:test";
import assert from "node:assert/strict";
import { KYC_OUTBOUND_MIN } from "../../src/begriffe/mandant.ts";
import { bezahltMitTarif } from "../helpers/stripe-meldung-an-route.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const HTTP_OK = 200;

async function statuswechselNachZahlung(t, ergebnis) {
  const { store } = await makePgTestStore();
  await legeMandantAn(store, "t_order", { stripeCustomerId: "cus_t_order", stripePlanSlug: "starter" });
  const statuswechsel = [];
  const antwort = await bezahltMitTarif(t, {
    store,
    accounts: { setStatus: async (tenant, status) => statuswechsel.push([tenant, status]) },
    provision: async () => ergebnis,
    tenant: "t_order",
  });
  assert.equal(antwort.statusCode, HTTP_OK, "Stripe bekommt 200, auch wenn die Nummer noch nicht geklaert ist");
  assert.deepEqual(antwort.body, { received: true });
  assert.ok(await store.kycReached("t_order", KYC_OUTBOUND_MIN), "wer bezahlt hat, gilt als geprueft, auch wenn der Nummernkauf scheitert");
  return statuswechsel;
}

for (const { folge, grund, ergebnis, statuswechsel } of [
  { folge: "wird freigeschaltet", grund: "queued", ergebnis: { ok: true, wert: { reason: "queued" } }, statuswechsel: [["t_order", "active"]] },
  { folge: "bleibt, wie er war", grund: "tenant_cap", ergebnis: { ok: false, fehler: "tenant_cap" }, statuswechsel: [] },
]) {
  test(`Der Nummernkauf eines zahlenden Kunden endet mit '${grund}': der Kunde ${folge}`, async (t) => {
    assert.deepEqual(await statuswechselNachZahlung(t, ergebnis), statuswechsel);
  });
}
