import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";

import { TestClock } from "pg-boss";
import { config } from "../../src/config.ts";
import { createQueue } from "../../src/nummern/eingang.ts";
import { makeConfigOverrides } from "../helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";
import { echteDatenbank } from "./postgres-datenbank.js";

const { withConfigOverrides } = makeConfigOverrides(config);

const TESTBEGINN_MS = Date.UTC(2026, 10, 1, 8, 0, 0);

export function neueUhr() {
  return new TestClock(TESTBEGINN_MS);
}

function warteschlangenBau(t) {
  const queues = [];
  t.after(async () => {
    await Promise.all(queues.map((queue) => queue.stop()));
  });
  return (optionen) =>
    withConfigOverrides({ queueBackend: "pgboss" }, () => {
      const queue = createQueue(optionen);
      queues.push(queue);
      return queue;
    });
}

export function bossDatenbank(db) {
  const ausfuehren = async (text, werte) => {
    if (werte?.length) return db.query(text, werte);
    const ergebnisse = await db.exec(text);
    return { rows: ergebnisse.flatMap(({ rows }) => rows) };
  };
  return {
    async setSessionStatements(anweisungen) {
      for (const anweisung of anweisungen) await db.exec(anweisung);
    },
    async executeSql(text, werte) {
      try {
        return await ausfuehren(text, werte);
      } catch (fehler) {
        await db.query("ROLLBACK").catch(() => {});
        throw fehler;
      }
    },
  };
}

async function eigeneDatenbank(t) {
  const echt = await echteDatenbank(t);
  const verbindung = await echt.verbinden();
  return {
    queueOptionen: { connectionString: echt.adresse },
    abfragen: (sql, parameter) => verbindung.query(sql, parameter),
  };
}

async function testdatenbank() {
  const eingebettet = await neueTestdatenbank();
  return {
    queueOptionen: { bossOptions: { db: bossDatenbank(eingebettet) } },
    abfragen: (sql, parameter) => eingebettet.query(sql, parameter),
  };
}

async function umgebungAuf(t, datenbankOeffnen, optionen) {
  const baue = warteschlangenBau(t);
  const db = await datenbankOeffnen(t);
  const weitereQueue = (weitere = {}) => baue({ ...db.queueOptionen, ...optionen, ...weitere });
  return { db, queue: weitereQueue(), weitereQueue };
}

export function pgBossUmgebung(t, optionen = {}) {
  return umgebungAuf(t, eigeneDatenbank, optionen);
}

export function pgBossUmgebungAufTestdatenbank(t, optionen = {}) {
  return umgebungAuf(t, testdatenbank, optionen);
}

export function warteschlangeAnAdresse(t, adresse) {
  return warteschlangenBau(t)({ connectionString: adresse });
}

export async function wackeligeWarteschlange(t) {
  const baue = warteschlangenBau(t);
  const eingebettet = await neueTestdatenbank();
  const echt = bossDatenbank(eingebettet);
  const zustand = { ausfall: true };
  const db = {
    ...echt,
    executeSql: (...argumente) =>
      zustand.ausfall
        ? Promise.reject(new Error("Datenbank nicht erreichbar"))
        : echt.executeSql(...argumente),
  };
  const queue = baue({ bossOptions: { db } });
  return { db: { abfragen: (sql, parameter) => eingebettet.query(sql, parameter) }, queue, zustand };
}

export async function haengendeWarteschlange(t) {
  const baue = warteschlangenBau(t);
  const eingebettet = await neueTestdatenbank();
  const echt = bossDatenbank(eingebettet);
  const zustand = { haengt: false };
  const db = {
    ...echt,
    executeSql: (...argumente) => (zustand.haengt ? new Promise(() => {}) : echt.executeSql(...argumente)),
  };
  const queue = baue({ bossOptions: { db } });
  return { queue, zustand };
}

export async function verzoegerteWarteschlange(t, optionen = {}) {
  const baue = warteschlangenBau(t);
  const eingebettet = await neueTestdatenbank();
  const echt = bossDatenbank(eingebettet);
  const herzschlagPruefung = new AsyncLocalStorage();
  const zustand = {
    verzoegert: false,
    wartende: [],
    ankunft: new EventEmitter(),
    freigeben: () => zustand.wartende.splice(0).forEach((fertig) => fertig()),
  };
  const db = {
    ...echt,
    executeSql: async (...argumente) => {
      if (zustand.verzoegert && herzschlagPruefung.getStore())
        await new Promise((fertig) => {
          zustand.wartende.push(fertig);
          zustand.ankunft.emit("aenderung");
        });
      return echt.executeSql(...argumente);
    },
  };
  const queue = baue({ ...optionen, bossOptions: { db } });
  const ueberfaellige = () => herzschlagPruefung.run(true, queue.ueberfaellige);
  return { queue: { ...queue, ueberfaellige }, zustand };
}
