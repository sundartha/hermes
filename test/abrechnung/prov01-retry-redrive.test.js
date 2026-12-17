import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveProvisionRetry } from "../../src/billing/provision-trigger.ts";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVISION_NUMBER_JOB } from "../../src/begriffe/nummern-vergabe.ts";
import { TENANT_STATUS, KYC_LEVEL } from "../../src/begriffe/mandant.ts";

const NOW = Date.parse("2026-07-03T12:00:00.000Z");
const TENANT = "t1";

const tenant = (o = {}) => ({ id: TENANT, status: TENANT_STATUS.ACTIVE, kycLevel: KYC_LEVEL.CARD, country: "DE", ...o });
const num = (o = {}) => ({ id: "num1", tenantId: TENANT, status: NUMBER_STATUS.REQUESTED, e164: null, provider: "telnyx", providerNumberId: null, ...o });
const job = (o = {}) => ({ id: "job1", numberId: "num1", tenantId: TENANT, kind: PROVISION_NUMBER_JOB, status: PROVISIONING_JOB_STATUS.QUEUED, idempotencyKey: "provision_num1", attempts: 0, lastError: null, createdAt: new Date(NOW - 60000).toISOString(), ...o });
const state = ({ numbers = [num()], jobs = [job()], tenants = [tenant()] } = {}) => ({ tenants, numbers, provisioningJobs: jobs });
const opts = () => ({ tenantId: TENANT, maxNumbers: 100, maxNumbersPerTenant: 100 });

test("junger stuck-requested+queued -> redrive + numberId + jobId + job (kein fresh request)", () => {
  const s = state();
  const r = resolveProvisionRetry(s, opts());
  assert.equal(r.ok, true);
  assert.equal(r.wert.reason, "redrive");
  assert.equal(r.wert.numberId, "num1");
  assert.equal(r.wert.jobId, "job1");
  assert.equal(r.wert.job?.idempotencyKey, "provision_num1");
  assert.equal(s.numbers.length, 1, "KEINE neue Nummer angefragt");
});

for (const status of [NUMBER_STATUS.REQUESTED, NUMBER_STATUS.PROVISIONING]) {
  test(`haengende Nummer ${status} mit Auftrag ohne Anlagezeit -> redrive derselben Nummer, keine Altersgrenze`, () => {
    const s = state({ numbers: [num({ status })], jobs: [job({ createdAt: undefined })] });
    const r = resolveProvisionRetry(s, opts());
    assert.equal(r.ok, true, "erwartet: eine haengende Nummer wird unabhaengig vom Alter ihres Auftrags wieder aufgenommen");
    assert.equal(r.wert.reason, "redrive");
    assert.equal(r.wert.numberId, "num1");
    assert.equal(r.wert.jobId, "job1");
    assert.equal(s.numbers.length, 1, "KEINE neue Nummer angefragt");
  });
}

test("requested OHNE queued-Job -> already_provisioned (Dry-Run-Onboard, kein stuck)", () => {
  const r = resolveProvisionRetry(state({ jobs: [] }), opts());
  assert.equal(r.ok, false);
  assert.equal(r.fehler, "already_provisioned");
});

test("aktive Nummer -> already_provisioned (Idempotenz, kein Doppelkauf)", () => {
  const r = resolveProvisionRetry(state({ numbers: [num({ status: NUMBER_STATUS.ACTIVE })], jobs: [] }), opts());
  assert.equal(r.fehler, "already_provisioned");
});

test("terminal failed -> frische requested-Nummer (Bestandsschutz)", () => {
  const s = state({ numbers: [num({ id: "num_old", status: NUMBER_STATUS.FAILED })], jobs: [] });
  const r = resolveProvisionRetry(s, opts());
  assert.equal(r.ok, true);
  assert.equal(r.wert.number?.status, "requested");
  assert.equal(s.numbers.length, 2, "eine NEUE requested-Nummer angefragt");
});
