import assert from "node:assert/strict";
import { test } from "node:test";

import { PAYMENT_METHOD_TYPE_CARD } from "../../src/billing/payment-method-eligibility.ts";
import { createQueue } from "../../src/queue/registry.ts";
import { makeProvisioningOrchestrator } from "../../src/worker/provisioning-orchestrator.ts";
import { handleProvisionJob } from "../../src/worker/provisioning.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { fakeBilling, fakeProvisioner } from "../helpers.js";
import { makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_kauf_gebuehr";
const NUMMER_ID = "num_kauf_gebuehr";
const EINRICHTUNGSGEBUEHR_CENT = 1500;
const ZAHLWAEHRUNG = "eur";
const GEKAUFTE_NUMMER = "+12025550101";

const findNumber = (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id) ?? null;

async function kaufeOhneSchalter() {
  const { store } = await makePgTestStore();
  await store.ensureTenant(MANDANT);
  const zustand = store.load();
  zustand.tenants.push({ id: MANDANT, status: "active", stripeCustomerId: "cus_kauf_gebuehr", stripePaymentMethodId: "pm_kauf_gebuehr", stripePaymentMethodType: PAYMENT_METHOD_TYPE_CARD });
  zustand.numbers.push({ id: NUMMER_ID, tenantId: MANDANT, provider: "telnyx", status: "requested", e164: null, country: "US" });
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
  return { nummer: findNumber(zustand, NUMMER_ID), billing, monatsbelege };
}

test("Nummernkauf mit PAYMENT_ENABLED=false reserviert die Einrichtungsgebuehr und bucht sie nach der Bestellung", async () => {
  const { nummer, billing } = await kaufeOhneSchalter();

  assert.deepEqual(
    billing.log.map(([vorgang]) => vorgang),
    ["placeHold", "captureHold"],
    "jeder Nummernkauf reserviert die Einrichtungsgebuehr und bucht sie nach der Bestellung, ohne Schalter",
  );
  const [, reservierung] = billing.log[0];
  assert.equal(reservierung.amountCents, EINRICHTUNGSGEBUEHR_CENT);
  assert.equal(reservierung.currency, ZAHLWAEHRUNG);
  assert.equal(reservierung.customerId, "cus_kauf_gebuehr");
  assert.deepEqual(billing.log[1], ["captureHold", "pi_fake_1", EINRICHTUNGSGEBUEHR_CENT]);
  assert.equal(nummer.status, "active");
  assert.equal(nummer.e164, GEKAUFTE_NUMMER);
  assert.equal(nummer.paymentIntentId, "pi_fake_1");
});

test("Nummernkauf mit PAYMENT_ENABLED=false bucht den ersten Nummernmonat der neuen Nummer", async () => {
  const { monatsbelege } = await kaufeOhneSchalter();

  assert.deepEqual(monatsbelege, [NUMMER_ID], "jeder Nummernkauf bucht den ersten Nummernmonat, ohne Schalter");
});
