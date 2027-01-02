import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mock, test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { neueUhr, pgBossUmgebung } from "../gemeinsam/pgboss-umgebung.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { makePgTestStore, warteBis } from "../pg-helpers.js";
import { makeMemoryQueue, makeProvisioningOrchestrator } from "../../src/nummern/eingang.ts";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const TAKT_MS = 2000;
const MINUTE_MS = 60_000;
const ABFRAGEN_ZUM_ABWARTEN = 20;
const FUENF = Object.freeze(["cus_1", "cus_2", "cus_3", "cus_4", "cus_5"]);
const SIEBEN = Object.freeze([...FUENF, "cus_6", "cus_7"]);

const BACKENDS = [
  { name: "Speicher", baue: async () => makeMemoryQueue() },
  { name: "pg-boss", baue: async (t) => (await pgBossUmgebung(t)).queue },
];

function verarbeitung({ haengt = [] } = {}) {
  const begonnen = [];
  const fertig = [];
  const ereignisse = new EventEmitter();
  const tore = new Map(haengt.map((kunde) => [kunde, Promise.withResolvers()]));
  const lies = (t, liste, genug) => warteBis(t, { quellen: [ereignisse] }, () => (genug(liste) ? liste : null));
  return {
    begonnen,
    fertig,
    async handler(kunde) {
      begonnen.push(kunde);
      ereignisse.emit("aenderung");
      await tore.get(kunde)?.promise;
      fertig.push(kunde);
      ereignisse.emit("aenderung");
    },
    gibFrei: (kunde) => tore.get(kunde).resolve(),
    gibAlleFrei: () => tore.forEach(({ resolve }) => resolve()),
    bisBegonnen: (t, anzahl) => lies(t, begonnen, ({ length }) => length >= anzahl),
    bisFertig: (t, anzahl) => lies(t, fertig, ({ length }) => length >= anzahl),
  };
}

async function starteServer(t, queue, verhalten) {
  t.after(verhalten.gibAlleFrei);
  const { store } = await makePgTestStore();
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({ ...OHNE_EL_ZUGANG, paymentEnabled: false, provisioningEnabled: false }),
    queue,
    metering: {},
    numberProvisioning: () => ({}),
    handleProvisionJob: async () => ({}),
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    stripeKundeHandler: verhalten.handler,
  });
  await orchestrator.startQueue();
  return {
    stopQueue: orchestrator.stopQueue,
    async reiheEin(kunden) {
      for (const kunde of kunden) await orchestrator.reiheStripeKundeEin(kunde);
    },
  };
}

function takteSimulieren(t) {
  mock.timers.enable({ apis: ["setInterval"] });
  t.after(() => mock.timers.reset());
  return () => mock.timers.tick(TAKT_MS);
}

async function eineAbfrageVergeht(queue) {
  await queue.drain(() => undefined, "keine_art");
  await new Promise((weiter) => setImmediate(weiter));
}

async function warteschlangeKommtZurRuhe(queue) {
  for (let mal = 0; mal < ABFRAGEN_ZUM_ABWARTEN; mal += 1) await eineAbfrageVergeht(queue);
}

async function taktetBis(taktVergeht, queue, erreicht) {
  let offen = true;
  const takte = async () => {
    while (offen) {
      taktVergeht();
      await eineAbfrageVergeht(queue);
    }
  };
  await Promise.all([erreicht.finally(() => { offen = false; }), takte()]);
}

for (const { name, baue } of BACKENDS) {
  test(`Sieben Kunden warten, und die ersten fünf hängen (${name}): Ein Server bearbeitet über mehrere Takte hinweg nur fünf zugleich, und den sechsten beginnt er, sobald einer fertig ist`, ZEITGRENZE, async (t) => {
    const queue = await baue(t);
    const taktVergeht = takteSimulieren(t);
    const verhalten = verarbeitung({ haengt: SIEBEN });
    const server = await starteServer(t, queue, verhalten);
    await server.reiheEin(SIEBEN);

    for (let takt = 0; takt < 3; takt += 1) {
      taktVergeht();
      await verhalten.bisBegonnen(t, 5);
      await warteschlangeKommtZurRuhe(queue);
    }
    assert.equal(verhalten.begonnen.length, 5, `zugleich begonnen: ${verhalten.begonnen}`);

    verhalten.gibFrei(verhalten.begonnen[0]);
    await verhalten.bisBegonnen(t, 6);
    await warteschlangeKommtZurRuhe(queue);
    assert.equal(verhalten.begonnen.length, 6, `begonnen, nachdem einer fertig ist: ${verhalten.begonnen}`);
  });

  test(`Ein Kunde hängt (${name}): Die anderen werden fertig, auch wer erst danach eingereiht wird`, ZEITGRENZE, async (t) => {
    const queue = await baue(t);
    const taktVergeht = takteSimulieren(t);
    const verhalten = verarbeitung({ haengt: ["cus_haengt"] });
    const server = await starteServer(t, queue, verhalten);
    await server.reiheEin(["cus_haengt", ...SIEBEN]);
    taktVergeht();
    await verhalten.bisFertig(t, 7);

    await server.reiheEin(["cus_spaeter"]);
    await taktetBis(taktVergeht, queue, verhalten.bisFertig(t, 8));

    assert.deepEqual([...verhalten.fertig].sort(), [...SIEBEN, "cus_spaeter"]);
  });

  test(`Fünf Takte lang wartet kein Kunde, dann kommen sieben (${name}): Der Server beginnt fünf zugleich, denn ein leerer Abruf belegt keinen Platz`, ZEITGRENZE, async (t) => {
    const queue = await baue(t);
    const taktVergeht = takteSimulieren(t);
    const verhalten = verarbeitung({ haengt: SIEBEN });
    const server = await starteServer(t, queue, verhalten);
    await server.reiheEin(["cus_zuvor"]);
    taktVergeht();
    await verhalten.bisFertig(t, 1);
    await warteschlangeKommtZurRuhe(queue);
    for (let takt = 0; takt < 5; takt += 1) {
      taktVergeht();
      await warteschlangeKommtZurRuhe(queue);
    }

    await server.reiheEin(SIEBEN);
    await taktetBis(taktVergeht, queue, verhalten.bisBegonnen(t, 1 + 5));
    await warteschlangeKommtZurRuhe(queue);

    assert.equal(verhalten.begonnen.length, 1 + 5, `cus_zuvor und fünf der sieben begonnen: ${verhalten.begonnen}`);
  });

  test(`Hermes wird abgeschaltet, während fünf Kunden laufen und zwei warten (${name}): Er beendet die fünf und beginnt die zwei nicht mehr`, ZEITGRENZE, async (t) => {
    const queue = await baue(t);
    const taktVergeht = takteSimulieren(t);
    const verhalten = verarbeitung({ haengt: SIEBEN });
    const server = await starteServer(t, queue, verhalten);
    await server.reiheEin(SIEBEN);
    taktVergeht();
    const laufende = [...(await verhalten.bisBegonnen(t, 5))].sort();

    const fertigBeimEnde = server.stopQueue().then(() => [...verhalten.fertig].sort());
    await new Promise((weiter) => setImmediate(weiter));
    verhalten.gibAlleFrei();

    assert.deepEqual(await fertigBeimEnde, laufende);
    assert.deepEqual([...verhalten.begonnen].sort(), laufende);
  });
}

test("Sieben Kunden warten, und fünfmal scheitert das Abholen an der Datenbank: In der Zeit beginnt keiner, und danach beginnt der Server fünf zugleich", ZEITGRENZE, async (t) => {
  const { db, queue } = await pgBossUmgebung(t);
  const taktVergeht = takteSimulieren(t);
  const verhalten = verarbeitung({ haengt: SIEBEN });
  const server = await starteServer(t, queue, verhalten);
  await server.reiheEin(SIEBEN);
  const stoerung = await stoereDatenbank(t, db.abfragen, { tabelle: "pgboss.job", bei: "UPDATE", wenn: "NEW.state = 'active'" });
  for (let takt = 0; takt < 5; takt += 1) {
    taktVergeht();
    await warteschlangeKommtZurRuhe(queue);
  }
  assert.deepEqual(verhalten.begonnen, [], "solange das Abholen scheitert, beginnt kein Kunde");

  await stoerung.beheben();
  await taktetBis(taktVergeht, queue, verhalten.bisBegonnen(t, 5));
  await warteschlangeKommtZurRuhe(queue);

  assert.equal(verhalten.begonnen.length, 5, `zugleich begonnen: ${verhalten.begonnen}`);
});

test("Ein Server hängt mit fünf Kunden: Die wartenden zwei übernimmt ein anderer Server", ZEITGRENZE, async (t) => {
  const { queue, weitereQueue } = await pgBossUmgebung(t);
  const taktVergeht = takteSimulieren(t);
  const haengend = verarbeitung({ haengt: SIEBEN });
  const ersterServer = await starteServer(t, queue, haengend);
  await ersterServer.reiheEin(SIEBEN);
  taktVergeht();
  await haengend.bisBegonnen(t, 5);

  const gesund = verarbeitung();
  await starteServer(t, weitereQueue(), gesund);
  taktVergeht();
  await gesund.bisFertig(t, 2);

  assert.deepEqual([...haengend.begonnen, ...gesund.fertig].sort(), SIEBEN);
});

test("Ein Server stirbt mitten in der Verarbeitung eines Kunden: Der Minutenlauf reiht ihn neu ein, und spätestens nach zehn Minuten bearbeitet ihn ein anderer Server", ZEITGRENZE, async (t) => {
  const clock = neueUhr();
  const { db, queue } = await pgBossUmgebung(t, { clock });
  const taktVergeht = takteSimulieren(t);
  const gesund = verarbeitung();
  const server = await starteServer(t, queue, gesund);
  await server.reiheEin(["cus_absturz"]);
  await db.abfragen("UPDATE pgboss.job SET state = 'active', started_on = to_timestamp($1 / 1000.0) WHERE name = 'stripe_kunde'", [clock.now()]);

  for (let minute = 0; minute < 10; minute += 1) {
    await clock.tick(MINUTE_MS);
    await server.reiheEin(["cus_absturz"]);
  }
  taktVergeht();
  await gesund.bisFertig(t, 1);

  assert.deepEqual(gesund.fertig, ["cus_absturz"]);
});

test("Die Bearbeitung eines Kunden bricht ab: Die Warteschlange versucht es nicht von selbst erneut, das entscheidet allein der Vermerk des Kunden", ZEITGRENZE, async (t) => {
  const clock = neueUhr();
  const { queue } = await pgBossUmgebung(t, { clock });
  const auftrag = { kind: "stripe_kunde", payload: { kunde: "cus_bricht_ab" }, idempotencyKey: "stripe_kunde_cus_bricht_ab" };
  await queue.enqueue(auftrag);
  let versuche = 0;
  const brichtAb = async () => {
    versuche += 1;
    throw new Error("Datenbank nicht erreichbar");
  };
  await queue.drain(brichtAb, "stripe_kunde", { gleichzeitig: 5 });

  await clock.tick(20 * MINUTE_MS);
  await queue.drain(brichtAb, "stripe_kunde", { gleichzeitig: 5 });

  assert.equal(versuche, 1);
});
