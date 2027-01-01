import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { zustandInPgBoss } from "../gemeinsam/auftrag-ausgang.js";
import { neueUhr, pgBossUmgebung } from "../gemeinsam/pgboss-umgebung.js";
import { fakeBilling, fakeProvisioner } from "../helpers.js";
import { auftraegeIn, nummernIn, speicherMitNummern } from "../pg-helpers.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeGracefulShutdown } from "../../src/abschalten.js";
import { makeProvisioningOrchestrator, handleProvisionJob } from "../../src/nummern/eingang.ts";
import { findNumber } from "../../src/begriffe/eingang.ts";

const TAKT_MS = 30_000;
const GESAMTFRIST_MS = 8000;
const TENANT = "t_abschalten";

const nummer = (id) => ({ id, tenantId: TENANT, status: "provisioning" });
const auftrag = (numberId) => ({
  kind: "provision_number",
  payload: { numberId, tenantId: TENANT },
  idempotencyKey: `provision_${numberId}`,
});

function haengenderKauf() {
  const { promise: hatBegonnen, resolve: begonnen } = Promise.withResolvers();
  const { promise: frei, resolve: freigeben } = Promise.withResolvers();
  const bestellt = [];
  const anbieter = fakeProvisioner({
    async orderNumber({ customerReference }) {
      bestellt.push(customerReference);
      begonnen();
      await frei;
      return { e164: "+4915799990001", providerNumberId: "num_ext_abschalten" };
    },
  });
  return { anbieter, bestellt, hatBegonnen, freigeben };
}

function baueOrchestrator({ queue, store, anbieter }) {
  return makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({
      ...OHNE_EL_ZUGANG,
      paymentEnabled: false,
      provisioningEnabled: true,
      provisioningRedriveMaxAgeMs: 3_600_000,
    }),
    queue,
    billing: fakeBilling(),
    metering: { recordNumberMonthMeter: () => {} },
    numberProvisioning: () => anbieter,
    handleProvisionJob,
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber,
  });
}

function abschaltung({ orchestrator, freigeben, standBeimFlush = () => null }) {
  const ausstiege = [];
  const flushStaende = [];
  const gracefulShutdown = makeGracefulShutdown({
    httpServer: { close: (fertig) => fertig(), closeIdleConnections() {} },
    store: {
      schreibvorgaengeAbwarten: async (bis) => {
        await bis;
        flushStaende.push(await standBeimFlush());
      },
    },
    config: { server: { shutdownDrainTimeoutMs: GESAMTFRIST_MS } },
    stopQueue: () => {
      setImmediate(freigeben);
      return orchestrator.stopQueue();
    },
    exit: (code) => ausstiege.push(code),
    log: () => {},
    logError: () => {},
  });
  return { gracefulShutdown, ausstiege, flushStaende };
}

test("Laeuft beim Abschalten noch ein Nummernkauf, wartet Hermes auf ihn, bevor es die letzten Schreibvorgaenge abschliesst", async (t) => {
  const umgebung = await pgBossUmgebung(t, { clock: neueUhr() });
  const { store, db } = await speicherMitNummern({
    numbers: [nummer("num_a2")],
    provisioningJobs: [{ id: "job_num_a2", tenantId: TENANT, numberId: "num_a2" }],
  });
  const { anbieter, hatBegonnen, freigeben } = haengenderKauf();
  const orchestrator = baueOrchestrator({ queue: umgebung.queue, store, anbieter });
  const id = await umgebung.queue.enqueue(auftrag("num_a2"));
  void orchestrator.runProvisioningDrainExclusive();
  await hatBegonnen;

  const lauf = abschaltung({
    orchestrator,
    freigeben,
    standBeimFlush: async () => [...(await nummernIn(db)), ...(await auftraegeIn(db))].map((zeile) => zeile.status),
  });
  await lauf.gracefulShutdown("SIGTERM");

  assert.deepEqual(lauf.flushStaende, [["active", "done"]]);
  assert.equal(await zustandInPgBoss(umgebung.db, id), "done");
  assert.deepEqual(lauf.ausstiege, [0]);
});

test("Nach dem Abschalten kauft Hermes keine Nummer mehr, ein spaeterer Auftrag bleibt fuer den naechsten Server liegen", async (t) => {
  const umgebung = await pgBossUmgebung(t, { clock: neueUhr() });
  mock.timers.enable({ apis: ["setInterval"] });
  t.after(() => mock.timers.reset());
  const { store, db } = await speicherMitNummern({ numbers: [nummer("num_a3_laufend"), nummer("num_a3_spaeter")] });
  const { anbieter, bestellt, hatBegonnen, freigeben } = haengenderKauf();
  const orchestrator = baueOrchestrator({ queue: umgebung.queue, store, anbieter });
  await orchestrator.startQueue();
  await umgebung.queue.enqueue(auftrag("num_a3_laufend"));
  const abruf = orchestrator.runProvisioningDrainExclusive();
  await hatBegonnen;
  await abschaltung({ orchestrator, freigeben }).gracefulShutdown("SIGTERM");
  await abruf;

  assert.equal((await orchestrator.queueProvisioning("num_a3_spaeter", TENANT)).ok, true);
  const spaeter = await umgebung.weitereQueue().enqueue(auftrag("num_a3_spaeter"));
  mock.timers.tick(3 * TAKT_MS);
  await orchestrator.runProvisioningDrainExclusive();

  assert.deepEqual(bestellt, ["hermes-num_a3_laufend"]);
  assert.equal(await zustandInPgBoss(umgebung.db, spaeter), "queued");
  assert.deepEqual((await auftraegeIn(db)).map((zeile) => zeile.status), ["queued"]);
});
