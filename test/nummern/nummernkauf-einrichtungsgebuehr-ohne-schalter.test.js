import assert from "node:assert/strict";
import { test } from "node:test";

import { createQueue, makeProvisioningOrchestrator, handleProvisionJob } from "../../src/nummern/eingang.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { fakeBilling, fakeProvisioner } from "../helpers.js";
import { nummernIn, speicherMitNummern } from "../pg-helpers.js";

const ZAHLUNGSART_KARTE = "card";
const MANDANT = "t_kauf_gebuehr";
const NUMMER_ID = "num_kauf_gebuehr";
const EINRICHTUNGSGEBUEHR_CENT = 1500;
const ZAHLWAEHRUNG = "eur";
const GEKAUFTE_NUMMER = "+12025550101";

const findNumber = (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id) ?? null;

async function kaufeOhneSchalter() {
  const { store, db } = await speicherMitNummern({ numbers: [{ id: NUMMER_ID, tenantId: MANDANT, status: "provisioning", country: "US" }] });
  store.setTenantStripe(MANDANT, { customerId: "cus_kauf_gebuehr", paymentMethodId: "pm_kauf_gebuehr", paymentMethodType: ZAHLUNGSART_KARTE });
  const queue = createQueue();
  queue.enqueue({ kind: "provision_number", payload: { numberId: NUMMER_ID }, idempotencyKey: `provision_${NUMMER_ID}` });
  const billing = fakeBilling();
  const monatsbelege = [];
  await makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({
      ...OHNE_EL_ZUGANG,
      paymentEnabled: false,
      numberSetupFeeCents: EINRICHTUNGSGEBUEHR_CENT,
      paymentCurrency: ZAHLWAEHRUNG,
    }),
    queue,
    billing,
    metering: { recordNumberMonthMeter: (nummer) => monatsbelege.push(nummer.id), recordDueNumberMonthMeters: () => ({}) },
    numberProvisioning: () => fakeProvisioner(),
    handleProvisionJob,
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    recordProvisioningJob: () => null,
    markProvisioningJob: () => null,
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber,
  }).runProvisioningDrainExclusive();
  await store.drainFlushes();
  const [nummer] = await nummernIn(db);
  return { nummer, billing, monatsbelege };
}

test("Nummernkauf mit PAYMENT_ENABLED=false reserviert keine Einrichtungsgebuehr und bucht keine ab", async () => {
  const { nummer, billing } = await kaufeOhneSchalter();

  assert.deepEqual(
    billing.log.map(([vorgang]) => vorgang),
    [],
    "der Nummernkauf reserviert und bucht keine Einrichtungsgebuehr, die zahlt der Kunde auf der Stripe-Bezahlseite",
  );
  assert.equal(nummer.status, "active");
  assert.equal(nummer.e164, GEKAUFTE_NUMMER);
});

test("Nummernkauf mit PAYMENT_ENABLED=false bucht den ersten Nummernmonat der neuen Nummer", async () => {
  const { monatsbelege } = await kaufeOhneSchalter();

  assert.deepEqual(monatsbelege, [NUMMER_ID], "jeder Nummernkauf bucht den ersten Nummernmonat, ohne Schalter");
});
