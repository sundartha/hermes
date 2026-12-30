import { TestClock, fromPglite } from "pg-boss";
import { config } from "../../src/config.ts";
import { createQueue } from "../../src/nummern/eingang.ts";
import { makeConfigOverrides } from "../helpers.js";
import { neuePglite } from "../pglite-helfer.js";
import { POSTGRES_VARIABLE, echteDatenbank } from "./echtes-postgres.js";

const { withConfigOverrides } = makeConfigOverrides(config);

const TESTBEGINN_MS = Date.UTC(2026, 10, 1, 8, 0, 0);

export function neueUhr() {
  return new TestClock(TESTBEGINN_MS);
}

async function datenbank(t) {
  if (process.env[POSTGRES_VARIABLE]) {
    const echt = await echteDatenbank(t);
    const verbindung = await echt.verbinden();
    return {
      art: "postgres",
      queueOptionen: { connectionString: echt.adresse },
      abfragen: (sql, parameter) => verbindung.query(sql, parameter),
    };
  }
  const eingebettet = await neuePglite();
  return {
    art: "pglite",
    queueOptionen: { bossOptions: { db: fromPglite(eingebettet), backend: "pglite" } },
    abfragen: (sql, parameter) => eingebettet.query(sql, parameter),
  };
}

export async function pgBossUmgebung(t, optionen = {}) {
  const queues = [];
  t.after(async () => {
    await Promise.all(queues.map((queue) => queue.stop()));
  });
  const db = await datenbank(t);
  const weitereQueue = (weitere = {}) =>
    withConfigOverrides({ queueBackend: "pgboss" }, () => {
      const queue = createQueue({ ...db.queueOptionen, ...optionen, ...weitere });
      queues.push(queue);
      return queue;
    });
  return { db, queue: weitereQueue(), weitereQueue };
}

export function warteschlangeAnAdresse(t, adresse) {
  const queue = withConfigOverrides({ queueBackend: "pgboss" }, () => createQueue({ connectionString: adresse }));
  t.after(() => queue.stop());
  return queue;
}

export async function pgliteUmgebung(t, optionen = {}) {
  const queues = [];
  t.after(async () => {
    await Promise.all(queues.map((queue) => queue.stop()));
  });
  const eingebettet = await neuePglite();
  const db = {
    art: "pglite",
    queueOptionen: { bossOptions: { db: fromPglite(eingebettet), backend: "pglite" } },
    abfragen: (sql, parameter) => eingebettet.query(sql, parameter),
  };
  const weitereQueue = (weitere = {}) =>
    withConfigOverrides({ queueBackend: "pgboss" }, () => {
      const queue = createQueue({ ...db.queueOptionen, ...optionen, ...weitere });
      queues.push(queue);
      return queue;
    });
  return { db, queue: weitereQueue(), weitereQueue };
}

export async function wackeligeWarteschlange(t) {
  const queues = [];
  t.after(async () => {
    await Promise.all(queues.map((queue) => queue.stop()));
  });
  const eingebettet = await neuePglite();
  const echt = fromPglite(eingebettet);
  const zustand = { ausfall: true };
  const db = {
    ...echt,
    executeSql: (...argumente) =>
      zustand.ausfall
        ? Promise.reject(new Error("Datenbank nicht erreichbar"))
        : echt.executeSql(...argumente),
  };
  return withConfigOverrides({ queueBackend: "pgboss" }, () => {
    const queue = createQueue({ bossOptions: { db, backend: "pglite" } });
    queues.push(queue);
    return { db: { abfragen: (sql, parameter) => eingebettet.query(sql, parameter) }, queue, zustand };
  });
}

export async function haengendeWarteschlange(t) {
  const queues = [];
  t.after(async () => {
    await Promise.all(queues.map((queue) => queue.stop()));
  });
  const eingebettet = await neuePglite();
  const echt = fromPglite(eingebettet);
  const zustand = { haengt: false };
  const db = {
    ...echt,
    executeSql: (...argumente) => (zustand.haengt ? new Promise(() => {}) : echt.executeSql(...argumente)),
  };
  return withConfigOverrides({ queueBackend: "pgboss" }, () => {
    const queue = createQueue({ bossOptions: { db, backend: "pglite" } });
    queues.push(queue);
    return { queue, zustand };
  });
}

export async function verzoegerteWarteschlange(t, optionen = {}) {
  const queues = [];
  t.after(async () => {
    await Promise.all(queues.map((queue) => queue.stop()));
  });
  const eingebettet = await neuePglite();
  const echt = fromPglite(eingebettet);
  const zustand = {
    verzoegert: false,
    wartende: [],
    freigeben: () => zustand.wartende.splice(0).forEach((fertig) => fertig()),
  };
  const db = {
    ...echt,
    executeSql: async (...argumente) => {
      if (zustand.verzoegert) await new Promise((fertig) => zustand.wartende.push(fertig));
      return echt.executeSql(...argumente);
    },
  };
  return withConfigOverrides({ queueBackend: "pgboss" }, () => {
    const queue = createQueue({ ...optionen, bossOptions: { db, backend: "pglite" } });
    queues.push(queue);
    return { queue, zustand };
  });
}
