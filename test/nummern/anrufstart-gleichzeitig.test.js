import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { MessageChannel } from "node:worker_threads";
import { mock, test } from "node:test";

import { mitAusgang, zustandInPgBoss } from "../gemeinsam/auftrag-ausgang.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { pgBossUmgebung } from "../gemeinsam/pgboss-umgebung.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeConfigOverrides } from "../helpers.js";
import { speicherMitNummern, warteBis } from "../pg-helpers.js";
import { config } from "../../src/config.ts";
import { createQueue, makeProvisioningOrchestrator } from "../../src/nummern/eingang.ts";

const { withConfigOverrides } = makeConfigOverrides(config);

const ZEITGRENZE_MS = 60_000;
const ANRUFSTART = "anrufstart";
const PROVISION = "provision_number";
const ANRUFSTART_TAKT_MS = 2000;
const GLEICHZEITIG = Object.freeze({ gleichzeitig: true });
const HAENGT = "haengt";
const WIRFT = "wirft";
const LAEUFT = "laeuft";

const naechsterZug = () => new Promise((fertig) => setImmediate(fertig));
const sortiert = (liste) => [...liste].sort();

const bis = (t, { quellen, bedingung, wasFehlt }) => warteAuf(wasFehlt, (signal) => warteBis({ signal }, { quellen }, bedingung), t.signal);

function haengendeWahl() {
  let freigeben;
  const wahl = new Promise((fertig) => {
    const offeneLeitung = new MessageChannel();
    offeneLeitung.port1.on("message", () => {});
    freigeben = () => {
      offeneLeitung.port1.close();
      fertig();
    };
  });
  return { wahl, freigeben: () => freigeben() };
}

const anrufAuftrag = (callId) => ({ kind: ANRUFSTART, payload: { callId }, idempotencyKey: callId });
const kaufAuftrag = (numberId) => ({ kind: PROVISION, payload: { numberId }, idempotencyKey: `provision_${numberId}` });

const speicherQueue = () => withConfigOverrides({ queueBackend: "memory" }, () => createQueue());

async function pgBossMitAusgang(t) {
  const { db, queue } = await pgBossUmgebung(t);
  return { queue, ausgang: (id) => zustandInPgBoss(db, id) };
}

const BACKENDS = [
  { name: "Speicher", baue: async () => speicherQueue(), baueMitAusgang: async () => mitAusgang(speicherQueue()) },
  { name: "pg-boss", baue: async (t) => (await pgBossUmgebung(t)).queue, baueMitAusgang: pgBossMitAusgang },
];

function beobachteAbrufe(queue) {
  const laufend = new Set();
  const drain = (...angaben) => {
    const abruf = Promise.resolve(queue.drain(...angaben));
    laufend.add(abruf);
    return abruf;
  };
  return { queue: { ...queue, drain }, alleAbrufeFertig: () => Promise.allSettled([...laufend]) };
}

function anrufHandlerNachAufrufReihenfolge(verhalten = []) {
  const begonnen = [];
  const beendet = [];
  const artVon = new Map();
  const freigaben = new Map();
  const ereignisse = new EventEmitter();
  const melde = () => ereignisse.emit("aenderung");
  let allesFreigegeben = false;
  const handler = (job) => {
    const callId = job.payload.callId;
    const vorgesehen = verhalten[begonnen.length] ?? LAEUFT;
    const art = allesFreigegeben && vorgesehen === HAENGT ? LAEUFT : vorgesehen;
    begonnen.push(callId);
    artVon.set(callId, art);
    melde();
    if (art === WIRFT) throw new Error(`Start von ${callId} kaputt`);
    if (art === HAENGT) {
      const haengt = haengendeWahl();
      freigaben.set(callId, [...(freigaben.get(callId) ?? []), haengt.freigeben]);
      return haengt.wahl.then(() => {
        beendet.push(callId);
        melde();
      });
    }
    beendet.push(callId);
    melde();
    return undefined;
  };
  const gibFrei = (callId) => (freigaben.get(callId) ?? []).forEach((fertig) => fertig());
  const gibAllesFrei = () => {
    allesFreigegeben = true;
    [...freigaben.values()].flat().forEach((fertig) => fertig());
  };
  const stand = () => `begonnen: ${JSON.stringify(begonnen)}, fertig: ${JSON.stringify(beendet)}`;
  const bisBegonnen = (t, genug, erwartet) =>
    bis(t, { quellen: [ereignisse], bedingung: () => genug(begonnen), wasFehlt: () => `${erwartet}; ${stand()}` });
  const bisBeendet = (t, genug, erwartet) =>
    bis(t, { quellen: [ereignisse], bedingung: () => genug(beendet), wasFehlt: () => `${erwartet}; ${stand()}` });
  return { handler, begonnen, beendet, artVon, gibFrei, gibAllesFrei, bisBegonnen, bisBeendet };
}

function baueOrchestrator({ queue, anrufstartHandler, provisioningEnabled = false, handleProvisionJob, store = { load: () => ({ numbers: [], provisioningJobs: [] }), save() {} } }) {
  return makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({
      ...OHNE_EL_ZUGANG,
      paymentEnabled: false,
      provisioningEnabled,
      provisioningRedriveMaxAgeMs: 3_600_000,
    }),
    queue,
    billing: {},
    metering: {},
    numberProvisioning: () => ({}),
    handleProvisionJob: handleProvisionJob ?? (async () => ({})),
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber: (s, id) => s.numbers.find((n) => n.id === id) ?? null,
    anrufstartHandler,
  });
}

function takteSimulieren(t) {
  mock.timers.enable({ apis: ["setInterval"] });
  t.after(() => mock.timers.reset());
}

async function reiheEin(queue, callIds) {
  const ids = {};
  for (const callId of callIds) ids[callId] = await queue.enqueue(anrufAuftrag(callId));
  return ids;
}

for (const backend of BACKENDS) {
  test(`Anrufstart gleichzeitig (${backend.name}): drei wartende Anrufe beginnen im selben Takt, obwohl der zuerst gestartete haengt`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const queue = await backend.baue(t);
    takteSimulieren(t);
    const spur = anrufHandlerNachAufrufReihenfolge([HAENGT]);
    t.after(spur.gibAllesFrei);
    const orchestrator = baueOrchestrator({ queue, anrufstartHandler: spur.handler });
    await orchestrator.startQueue();
    await reiheEin(queue, ["call_eins", "call_zwei", "call_drei"]);
    mock.timers.tick(ANRUFSTART_TAKT_MS);
    await spur.bisBegonnen(t, (b) => b.length >= 3, "alle drei Anrufstarts muessen im ersten Takt beginnen, auch wenn der erste haengt");
    assert.deepEqual(sortiert(spur.begonnen), ["call_drei", "call_eins", "call_zwei"]);
    assert.equal(spur.beendet.includes(spur.begonnen[0]), false, "der erste Anrufstart haengt noch, die anderen haben nicht auf ihn gewartet");
  });

  test(`Anrufstart gleichzeitig (${backend.name}): ein spaeter eingereihter Anruf beginnt mit dem naechsten Takt, auch wenn ein aelterer noch haengt`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const queue = await backend.baue(t);
    takteSimulieren(t);
    const spur = anrufHandlerNachAufrufReihenfolge([HAENGT]);
    t.after(spur.gibAllesFrei);
    const orchestrator = baueOrchestrator({ queue, anrufstartHandler: spur.handler });
    await orchestrator.startQueue();
    await reiheEin(queue, ["call_alt"]);
    mock.timers.tick(ANRUFSTART_TAKT_MS);
    await spur.bisBegonnen(t, (b) => b.includes("call_alt"), "der aeltere Anrufstart beginnt im ersten Takt");
    await reiheEin(queue, ["call_neu"]);
    mock.timers.tick(ANRUFSTART_TAKT_MS);
    await spur.bisBegonnen(t, (b) => b.includes("call_neu"), "ein spaeter eingereihter Anruf muss mit dem naechsten Takt beginnen, ohne auf den haengenden aelteren zu warten");
    assert.equal(spur.beendet.includes("call_alt"), false, "der aeltere Anrufstart haengt noch");
    assert.deepEqual(sortiert(spur.begonnen), ["call_alt", "call_neu"]);
  });

  test(`Anrufstart gleichzeitig (${backend.name}): ueber mehrere Takte wird jeder wartende Anruf genau einmal gestartet`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const queue = await backend.baue(t);
    takteSimulieren(t);
    const spur = anrufHandlerNachAufrufReihenfolge([HAENGT, HAENGT]);
    t.after(spur.gibAllesFrei);
    const orchestrator = baueOrchestrator({ queue, anrufstartHandler: spur.handler });
    await orchestrator.startQueue();
    await reiheEin(queue, ["call_a", "call_b"]);
    mock.timers.tick(ANRUFSTART_TAKT_MS);
    await spur.bisBegonnen(t, (b) => b.length >= 2, "beide wartenden Anrufe muessen im ersten Takt beginnen");
    for (let takt = 0; takt < 3; takt += 1) {
      mock.timers.tick(ANRUFSTART_TAKT_MS);
      await naechsterZug();
    }
    spur.gibAllesFrei();
    await orchestrator.stopQueue();
    assert.deepEqual(sortiert(spur.begonnen), ["call_a", "call_b"], "jeder Anruf genau einmal gestartet, auch wenn Takte waehrend laufender Starts kommen");
  });

  test(`Anrufstart gleichzeitig (${backend.name}): zwei Abrufe zur selben Zeit geben jeden Auftrag genau einmal an den Handler`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const queue = await backend.baue(t);
    const spur = anrufHandlerNachAufrufReihenfolge([HAENGT, HAENGT, HAENGT, HAENGT]);
    t.after(spur.gibAllesFrei);
    await reiheEin(queue, ["call_a", "call_b"]);
    const erster = queue.drain(spur.handler, ANRUFSTART, GLEICHZEITIG);
    const zweiter = queue.drain(spur.handler, ANRUFSTART, GLEICHZEITIG);
    await spur.bisBegonnen(t, (b) => b.length >= 2, "zwei Abrufe zur selben Zeit muessen beide Auftraege starten");
    assert.deepEqual(sortiert(spur.begonnen), ["call_a", "call_b"], "jeder Auftrag genau einmal am Handler");
    spur.gibAllesFrei();
    const [anzahlErster, anzahlZweiter] = await Promise.all([erster, zweiter]);
    assert.deepEqual(sortiert(spur.begonnen), ["call_a", "call_b"]);
    assert.equal(anzahlErster + anzahlZweiter, 2);
  });

  test(`Anrufstart gleichzeitig (${backend.name}): wirft ein Start oder haengt einer, laufen die anderen trotzdem durch`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { queue: warteschlange, ausgang } = await backend.baueMitAusgang(t);
    const beobachtet = beobachteAbrufe(warteschlange);
    const { queue } = beobachtet;
    takteSimulieren(t);
    const spur = anrufHandlerNachAufrufReihenfolge([WIRFT, HAENGT]);
    t.after(spur.gibAllesFrei);
    const orchestrator = baueOrchestrator({ queue, anrufstartHandler: spur.handler });
    await orchestrator.startQueue();
    const ids = await reiheEin(queue, ["call_a", "call_b", "call_c"]);
    mock.timers.tick(ANRUFSTART_TAKT_MS);
    await spur.bisBegonnen(t, (b) => b.length >= 3, "alle drei Anrufstarts muessen beginnen, obwohl einer wirft und einer haengt");
    const [, haengend, gut] = spur.begonnen;
    await spur.bisBeendet(t, (b) => b.includes(gut), "der gute Anrufstart laeuft durch, waehrend ein anderer haengt");
    assert.equal(spur.beendet.includes(haengend), false);
    spur.gibFrei(haengend);
    await beobachtet.alleAbrufeFertig();
    for (const [callId, id] of Object.entries(ids))
      assert.equal(await ausgang(id), spur.artVon.get(callId) === WIRFT ? "failed" : "done", `Auftrag ${callId}`);
    assert.equal(await queue.drain(spur.handler, ANRUFSTART), 0, "kein Anruf wartet noch, auch der gescheiterte wird nicht erneut gestartet");
  });

  test(`Anrufstart gleichzeitig (${backend.name}): Abschalten wartet auf alle laufenden Anrufstarts, nicht nur auf einen`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const queue = await backend.baue(t);
    takteSimulieren(t);
    const spur = anrufHandlerNachAufrufReihenfolge([HAENGT, HAENGT]);
    t.after(spur.gibAllesFrei);
    const orchestrator = baueOrchestrator({ queue, anrufstartHandler: spur.handler });
    await orchestrator.startQueue();
    await reiheEin(queue, ["call_a", "call_b"]);
    mock.timers.tick(ANRUFSTART_TAKT_MS);
    await spur.bisBegonnen(t, (b) => b.length >= 2, "beide wartenden Anrufe muessen im ersten Takt beginnen");
    let abgeschaltet = false;
    const stopp = orchestrator.stopQueue().then(() => {
      abgeschaltet = true;
    });
    const [zuerst, danach] = spur.begonnen;
    spur.gibFrei(zuerst);
    await spur.bisBeendet(t, (b) => b.includes(zuerst), "der freigegebene Anrufstart endet");
    for (let zug = 0; zug < 5; zug += 1) await naechsterZug();
    assert.equal(abgeschaltet, false, "ein Anrufstart laeuft noch, das Abschalten ist nicht fertig");
    spur.gibFrei(danach);
    await stopp;
    assert.deepEqual(sortiert(spur.beendet), ["call_a", "call_b"]);
  });

  test(`Anrufstart gleichzeitig (${backend.name}): Abschalten wartet auch auf einen haengenden Anrufstart aus einem frueheren Takt, wenn der spaetere schon fertig ist`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const queue = await backend.baue(t);
    takteSimulieren(t);
    const spur = anrufHandlerNachAufrufReihenfolge([HAENGT, HAENGT]);
    t.after(spur.gibAllesFrei);
    const orchestrator = baueOrchestrator({ queue, anrufstartHandler: spur.handler });
    await orchestrator.startQueue();
    await reiheEin(queue, ["call_a"]);
    mock.timers.tick(ANRUFSTART_TAKT_MS);
    await spur.bisBegonnen(t, (b) => b.includes("call_a"), "call_a beginnt im ersten Takt");
    await reiheEin(queue, ["call_b"]);
    mock.timers.tick(ANRUFSTART_TAKT_MS);
    await spur.bisBegonnen(t, (b) => b.includes("call_b"), "call_b beginnt im zweiten Takt, waehrend call_a haengt");
    let abgeschaltet = false;
    const stopp = orchestrator.stopQueue().then(() => {
      abgeschaltet = true;
    });
    spur.gibFrei("call_b");
    await spur.bisBeendet(t, (b) => b.includes("call_b"), "der Anrufstart aus dem zweiten Takt endet");
    for (let zug = 0; zug < 5; zug += 1) await naechsterZug();
    assert.equal(abgeschaltet, false, "der Anrufstart aus dem ersten Takt laeuft noch, das Abschalten darf nicht fertig sein");
    spur.gibFrei("call_a");
    await stopp;
    assert.deepEqual(sortiert(spur.beendet), ["call_a", "call_b"]);
  });

  test(`Nummernkauf (${backend.name}): zwei Nummernauftraege laufen weiter nacheinander`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const queue = await backend.baue(t);
    const begonnen = [];
    const ereignisse = new EventEmitter();
    const { wahl: ersterHaengt, freigeben } = haengendeWahl();
    t.after(freigeben);
    const { store } = await speicherMitNummern({
      numbers: ["num_a", "num_b"].map((id) => ({ id, tenantId: "t_gleich", status: "provisioning" })),
    });
    const orchestrator = baueOrchestrator({
      queue,
      store,
      provisioningEnabled: true,
      handleProvisionJob: async (_state, job) => {
        begonnen.push(job.payload.numberId);
        ereignisse.emit("aenderung");
        if (begonnen.length === 1) await ersterHaengt;
        return {};
      },
    });
    await queue.enqueue(kaufAuftrag("num_a"));
    await queue.enqueue(kaufAuftrag("num_b"));
    const lauf = orchestrator.runProvisioningDrainExclusive();
    await bis(t, { quellen: [ereignisse], bedingung: () => begonnen.length >= 1, wasFehlt: () => "der erste Nummernkauf beginnt" });
    for (let zug = 0; zug < 5; zug += 1) await naechsterZug();
    assert.equal(begonnen.length, 1, "der zweite Nummernkauf beginnt erst, wenn der erste fertig ist");
    freigeben();
    await lauf;
    assert.equal(begonnen.length, 2);
  });
}

test("Anrufstart gleichzeitig (Speicher): nach dem Abschalten startet kein Takt mehr einen Anruf, auch nachdem mehrere liefen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const queue = await BACKENDS[0].baue(t);
  takteSimulieren(t);
  const spur = anrufHandlerNachAufrufReihenfolge([HAENGT, HAENGT]);
  t.after(spur.gibAllesFrei);
  const orchestrator = baueOrchestrator({ queue, anrufstartHandler: spur.handler });
  await orchestrator.startQueue();
  await reiheEin(queue, ["call_a", "call_b"]);
  mock.timers.tick(ANRUFSTART_TAKT_MS);
  await spur.bisBegonnen(t, (b) => b.length >= 2, "beide wartenden Anrufe muessen im ersten Takt beginnen");
  const stopp = orchestrator.stopQueue();
  spur.gibAllesFrei();
  await stopp;
  queue.enqueue(anrufAuftrag("call_spaet"));
  mock.timers.tick(ANRUFSTART_TAKT_MS);
  await naechsterZug();
  assert.deepEqual(sortiert(spur.begonnen), ["call_a", "call_b"]);
  assert.equal(await queue.drain(() => undefined, ANRUFSTART), 1, "der spaete Anruf wartet noch");
});
