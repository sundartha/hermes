import { test } from "node:test";
import assert from "node:assert/strict";
import { neueUhr, pgBossUmgebung } from "../gemeinsam/pgboss-umgebung.js";
import { fakeBilling, fakeProvisioner } from "../helpers.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeGracefulShutdown } from "../../src/abschalten.js";
import { makeProvisioningOrchestrator, handleProvisionJob } from "../../src/nummern/eingang.ts";
import { findNumber, markProvisioningJob } from "../../src/store/state-ops.js";
import { auftraegeIn, nummernIn, speicherMitNummern } from "../pg-helpers.js";

const KIND = "provision_number";
const NUMBER = { PROVISIONING: "provisioning", ACTIVE: "active" };
const JOB = { QUEUED: "queued", DONE: "done" };

const GESAMTFRIST_MS = 8000;
const REDRIVE_MAX_ALTER_MS = 3_600_000;
const EXIT_OK = 0;
const EIN_KAUF = 1;
const TENANT = "t_abschalten_abruf";
const ANBIETER_NUMMER = { e164: "+4915799990002", providerNumberId: "num_ext_abruf" };
const NUMMER_A = "num_abruf_a";
const NUMMER_B = "num_abruf_b";

const auftrag = (numberId) => ({
  kind: KIND,
  payload: { numberId, tenantId: TENANT },
  idempotencyKey: `provision_${numberId}`,
});

test("Abruf-Stopp: ein nach dem Stopp faelliger Auftrag wird nicht gekauft, sondern zurueckgestellt", async (t) => {
  const umgebung = await pgBossUmgebung(t, { clock: neueUhr() });
  const { store, db } = await speicherMitNummern({
    numbers: [NUMMER_A, NUMMER_B].map((id) => ({ id, tenantId: TENANT, status: NUMBER.PROVISIONING })),
    provisioningJobs: [NUMMER_A, NUMMER_B].map((numberId) => ({ id: `job_${numberId}`, tenantId: TENANT, numberId })),
  });
  const bestellt = [];
  let oeffneKauf;
  const kaufTor = new Promise((fertig) => {
    oeffneKauf = fertig;
  });
  let kaufBegonnen;
  const hatBegonnen = new Promise((fertig) => {
    kaufBegonnen = fertig;
  });
  const anbieter = fakeProvisioner({
    async bestellungenZurReferenz() {
      return [];
    },
    async orderNumber() {
      bestellt.push(1);
      kaufBegonnen();
      await kaufTor;
      return ANBIETER_NUMMER;
    },
  });
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({
      ...OHNE_EL_ZUGANG,
      paymentEnabled: false,
      provisioningEnabled: true,
      provisioningRedriveMaxAgeMs: REDRIVE_MAX_ALTER_MS,
    }),
    queue: umgebung.queue,
    billing: fakeBilling(),
    metering: { recordNumberMonthMeter: () => {} },
    numberProvisioning: () => anbieter,
    handleProvisionJob,
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    recordProvisioningJob: (_state, { numberId }) => ({ id: `job_${numberId}` }),
    markProvisioningJob,
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber,
  });
  await umgebung.queue.enqueue(auftrag(NUMMER_A));
  void orchestrator.runProvisioningDrainExclusive();
  await hatBegonnen;
  const idB = await umgebung.queue.enqueue(auftrag(NUMMER_B));
  const ausstiege = [];
  const gracefulShutdown = makeGracefulShutdown({
    httpServer: { close: (fertig) => fertig(), closeIdleConnections() {} },
    store: { save: async () => {}, drainFlushes: async () => {} },
    config: { server: { shutdownDrainTimeoutMs: GESAMTFRIST_MS } },
    stopQueue: () => {
      setImmediate(oeffneKauf);
      return orchestrator.stopQueue();
    },
    exit: (code) => ausstiege.push(code),
    log: () => {},
    logError: () => {},
  });
  await gracefulShutdown("SIGTERM");
  assert.equal(bestellt.length, EIN_KAUF, "orderNumber nur fuer Nummer A");
  assert.deepEqual((await nummernIn(db)).map((zeile) => zeile.status), [NUMBER.ACTIVE, NUMBER.PROVISIONING]);
  assert.deepEqual((await auftraegeIn(db)).map((zeile) => zeile.status), [JOB.DONE, JOB.QUEUED]);
  assert.equal(await umgebung.queue.jobStatus(idB), JOB.QUEUED);
  assert.deepEqual(ausstiege, [EXIT_OK]);
});
