import assert from "node:assert/strict";
import { test } from "node:test";

import { createQueue, makeProvisioningOrchestrator, handleProvisionJob } from "../../src/nummern/eingang.ts";
import { fakeProvisioner } from "../helpers.js";
import { speicherMitNummern } from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const TENANT_ID = "t_geo_typwege";
const SETUP_FEE_CENTS = 50;
const EIN_DOLLAR_MICRO_CENTS = 100_000_000;
const PREIS = { currency: "USD", upfrontMicroCents: EIN_DOLLAR_MICRO_CENTS, monthlyMicroCents: EIN_DOLLAR_MICRO_CENTS };

const NUMMER_ID = "num_geo_typwege";

const BESTAND = { numbers: [{ id: NUMMER_ID, tenantId: TENANT_ID, status: "provisioning", country: "US" }] };

function buchungsKasse(holds) {
  return {
    async placeHold({ amountCents }) {
      holds.push(amountCents);
      return { paymentIntentId: "pi_geo" };
    },
    async captureHold() {},
    async cancelHold() {},
  };
}

async function kaufe(price) {
  const { store } = await speicherMitNummern(BESTAND);
  const holds = [];
  const provisioner = fakeProvisioner({
    async searchNumbers() {
      return [{ e164: "+12025550101", price }];
    },
  });
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({
      paymentEnabled: true,
      numberSetupFeeCents: SETUP_FEE_CENTS,
      paymentCurrency: "eur",
      provisioningEnabled: false,
    }),
    queue: createQueue(),
    billing: buchungsKasse(holds),
    metering: { recordNumberMonthMeter() {}, recordDueNumberMonthMeters: () => ({}) },
    numberProvisioning: () => provisioner,
    handleProvisionJob,
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber: (zustand, id) => zustand.numbers.find((number) => number.id === id) ?? null,
  });
  await orchestrator.queueProvisioning(NUMMER_ID, TENANT_ID);
  await orchestrator.runProvisioningDrainExclusive().catch(() => undefined);
  const bild = await store.nummernbildVon(TENANT_ID);
  return {
    holds,
    bestellungen: provisioner.orderCalls,
    job: bild.provisioningJobs.find((j) => j.numberId === NUMMER_ID),
    number: bild.numbers.find((n) => n.id === NUMMER_ID),
  };
}

test("Nummernkauf: ohne Reservierung, die Nummer kostet bei 1 Dollar im Monat und Kurs 0,92 genau 92 Cent", async () => {
  const { holds, job, number } = await kaufe(PREIS);
  assert.deepEqual(holds, [], "der Nummernkauf reserviert keine Einrichtungsgebuehr");
  assert.equal(job.status, "done");
  assert.equal(number.monthlyCostCents, 92);
});
