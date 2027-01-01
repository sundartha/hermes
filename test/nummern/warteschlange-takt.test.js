import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { zustandInPgBoss } from "../gemeinsam/auftrag-ausgang.js";
import { neueUhr, pgBossUmgebung, wackeligeWarteschlange } from "../gemeinsam/pgboss-umgebung.js";
import { fakeBilling, fakeProvisioner } from "../helpers.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { config } from "../../src/config.ts";
import { createQueue, makeProvisioningOrchestrator, handleProvisionJob } from "../../src/nummern/eingang.ts";
import { makeConfigOverrides } from "../helpers.js";
import { findNumber } from "../../src/begriffe/eingang.ts";
import { auftraegeIn, nummernIn, speicherMitNummern } from "../pg-helpers.js";

const { withConfigOverrides } = makeConfigOverrides(config);

const KIND = "provision_number";
const NUMBER = { PROVISIONING: "provisioning", FAILED: "failed" };
const JOB = { FAILED: "failed" };

const ZEITGRENZE_MS = 120_000;
const TAKT_MS = 30_000;
const MINUTE_MS = 60_000;
const TENANT = "t_takt";
const ANBIETER_FEHLER = "Anbieter nicht erreichbar";

async function speicherMitNummer() {
  const numberId = "num_takt";
  const { store, db } = await speicherMitNummern({
    numbers: [{ id: numberId, tenantId: TENANT, status: NUMBER.PROVISIONING }],
    provisioningJobs: [{ id: "job_takt", tenantId: TENANT, numberId }],
  });
  return { store, db, numberId };
}

function auftrag(numberId) {
  return {
    kind: KIND,
    payload: { numberId, tenantId: TENANT },
    idempotencyKey: `provision_${numberId}`,
  };
}

function zaehlenderHandler(verhalten = () => ({})) {
  const handler = {
    aufrufe: 0,
    handle: async (_zustand, _auftrag, deps) => {
      handler.aufrufe += 1;
      return verhalten({ versuch: handler.aufrufe, deps });
    },
  };
  return handler;
}

function beobachteteWarteschlange(queue) {
  const beobachter = { laeufe: [] };
  beobachter.queue = {
    ...queue,
    drain(handler) {
      const lauf = queue.drain(handler);
      beobachter.laeufe.push(lauf);
      return lauf;
    },
  };
  return beobachter;
}

function baueOrchestrator({ queue, store, handle, anbieter, provisioningEnabled = true }) {
  const beobachter = beobachteteWarteschlange(queue);
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({
      ...OHNE_EL_ZUGANG,
      paymentEnabled: false,
      provisioningEnabled,
      provisioningRedriveMaxAgeMs: 3_600_000,
    }),
    queue: beobachter.queue,
    billing: fakeBilling(),
    metering: { recordNumberMonthMeter: () => {} },
    numberProvisioning: () => anbieter,
    handleProvisionJob: handle,
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber,
  });
  return { orchestrator, beobachter };
}

function takteSimulieren(t) {
  mock.timers.enable({ apis: ["setInterval"] });
  t.after(() => mock.timers.reset());
}

const naechsterZug = () => new Promise((fertig) => setImmediate(fertig));

async function taktenUndAbwarten(beobachter, zeit = TAKT_MS) {
  mock.timers.tick(zeit);
  await naechsterZug();
  await Promise.allSettled(beobachter.laeufe);
}

async function pgBossBetrieb(t, optionen) {
  const clock = neueUhr();
  const umgebung = await pgBossUmgebung(t, { clock });
  takteSimulieren(t);
  const betrieb = baueOrchestrator({ queue: umgebung.queue, ...optionen });
  await betrieb.orchestrator.startQueue();
  return { ...umgebung, ...betrieb, clock };
}

test("K1b-T1: scheitert der erste Versuch vor dem Kauf, holt der Takt die Wiederholung ab, ohne Aufruf von außen", async (t) => {
  const { store, numberId } = await speicherMitNummer();
  const handler = zaehlenderHandler(({ versuch }) => {
    if (versuch === 1) throw new Error(ANBIETER_FEHLER);
    return {};
  });
  const betrieb = await pgBossBetrieb(t, { store, handle: handler.handle, anbieter: {} });
  const id = await betrieb.queue.enqueue(auftrag(numberId));
  await taktenUndAbwarten(betrieb.beobachter);
  assert.equal(handler.aufrufe, 1, "erster Versuch beim ersten Takt");
  await betrieb.clock.tick(MINUTE_MS);
  await taktenUndAbwarten(betrieb.beobachter);
  assert.equal(handler.aufrufe, 2);
  assert.equal(await zustandInPgBoss(betrieb.db, id), "done");
});

test("K1b-T1b: ein gescheiterter Kauf bleibt in der Job-Spur failed, die übersprungene Wiederholung überschreibt ihn nicht", async (t) => {
  const { store, db, numberId } = await speicherMitNummer();
  let kaeufe = 0;
  const anbieter = fakeProvisioner({
    async bestellungenZurReferenz() {
      return [];
    },
    async orderNumber() {
      kaeufe += 1;
      throw new Error(ANBIETER_FEHLER);
    },
  });
  const betrieb = await pgBossBetrieb(t, { store, handle: handleProvisionJob, anbieter });
  await betrieb.queue.enqueue(auftrag(numberId));
  await taktenUndAbwarten(betrieb.beobachter);
  assert.deepEqual((await nummernIn(db)).map((zeile) => zeile.status), [NUMBER.FAILED]);
  await betrieb.clock.tick(MINUTE_MS);
  await taktenUndAbwarten(betrieb.beobachter);
  assert.deepEqual(await auftraegeIn(db), [{ id: "job_takt", status: JOB.FAILED, lastError: ANBIETER_FEHLER }]);
  assert.equal(kaeufe, 1, "kein zweiter Kauf");
});

test("K1b-T3: mit memory gibt es keinen Takt, der Auftrag wartet weiter", async (t) => {
  const { store, numberId } = await speicherMitNummer();
  const handler = zaehlenderHandler();
  const queue = withConfigOverrides({ queueBackend: "memory" }, () => createQueue());
  takteSimulieren(t);
  const betrieb = baueOrchestrator({ queue, store, handle: handler.handle, anbieter: {} });
  await queue.enqueue(auftrag(numberId));
  await betrieb.orchestrator.startQueue();
  await taktenUndAbwarten(betrieb.beobachter, MINUTE_MS);
  assert.equal(handler.aufrufe, 0);
  assert.equal(await queue.drain(() => undefined, KIND), 1, "der Auftrag wartet noch");
});

test("K1b-T4: im Dry-Run (PROVISIONING_ENABLED=false) gibt es keinen Takt, der Auftrag wartet weiter", async (t) => {
  const { store, numberId } = await speicherMitNummer();
  const handler = zaehlenderHandler();
  const betrieb = await pgBossBetrieb(t, {
    store,
    handle: handler.handle,
    anbieter: {},
    provisioningEnabled: false,
  });
  const id = await betrieb.queue.enqueue(auftrag(numberId));
  await taktenUndAbwarten(betrieb.beobachter, MINUTE_MS);
  assert.equal(handler.aufrufe, 0);
  assert.equal(await zustandInPgBoss(betrieb.db, id), "queued");
});

test("K1b-T5: Während ein Kauf läuft, beginnen weitere Takte keinen zweiten, danach wird die wartende Nummer gekauft", async (t) => {
  const nummern = ["num_a", "num_b"];
  const { store } = await speicherMitNummern({
    numbers: nummern.map((id) => ({ id, tenantId: TENANT, status: NUMBER.PROVISIONING })),
    provisioningJobs: nummern.map((numberId) => ({ id: `job_${numberId}`, tenantId: TENANT, numberId })),
  });
  const { promise: ersterKaufFertig, resolve: ersterKaufDarfEnden } = Promise.withResolvers();
  const { promise: ersterKaufLaeuft, resolve: ersterKaufBegonnen } = Promise.withResolvers();
  const begonneneKaeufe = [];
  const handle = async (_zustand, { payload }) => {
    begonneneKaeufe.push(payload.numberId);
    ersterKaufBegonnen();
    if (payload.numberId === "num_a") await ersterKaufFertig;
    return {};
  };
  const betrieb = await pgBossBetrieb(t, { store, handle, anbieter: {} });
  await betrieb.queue.enqueue(auftrag("num_a"));
  mock.timers.tick(TAKT_MS);
  await ersterKaufLaeuft;
  await betrieb.queue.enqueue(auftrag("num_b"));

  mock.timers.tick(2 * TAKT_MS);
  await naechsterZug();
  const [, ...weitereAbrufe] = betrieb.beobachter.laeufe;
  await Promise.allSettled(weitereAbrufe);
  const waehrendDesErstenKaufs = [...begonneneKaeufe];
  ersterKaufDarfEnden();
  await Promise.allSettled(betrieb.beobachter.laeufe);
  await naechsterZug();
  await taktenUndAbwarten(betrieb.beobachter);

  assert.deepEqual(waehrendDesErstenKaufs, ["num_a"]);
  assert.deepEqual(begonneneKaeufe, ["num_a", "num_b"]);
});

test("K1b-T6: Fällt die Datenbank bei einem Takt aus, arbeitet der nächste Takt den Auftrag ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { store, numberId } = await speicherMitNummer();
  const handler = zaehlenderHandler();
  const { db, queue, zustand } = await wackeligeWarteschlange(t);
  zustand.ausfall = false;
  takteSimulieren(t);
  const betrieb = baueOrchestrator({ queue, store, handle: handler.handle, anbieter: {} });
  await betrieb.orchestrator.startQueue();
  const id = await queue.enqueue(auftrag(numberId));
  const unbehandelt = [];
  const merken = (grund) => unbehandelt.push(grund);
  process.on("unhandledRejection", merken);
  t.after(() => process.off("unhandledRejection", merken));
  t.mock.method(console, "error", () => {});
  zustand.ausfall = true;
  await taktenUndAbwarten(betrieb.beobachter);
  await naechsterZug();
  assert.equal(handler.aufrufe, 0);
  zustand.ausfall = false;
  await taktenUndAbwarten(betrieb.beobachter);
  assert.equal(handler.aufrufe, 1);
  assert.equal(await zustandInPgBoss(db, id), "done");
  assert.deepEqual(unbehandelt, []);
});
