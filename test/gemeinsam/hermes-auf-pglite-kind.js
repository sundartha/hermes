import { once } from "node:events";
import fs from "node:fs";
import pg from "pg";
import { poolAufPglite, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";
import { neueHermesDatenbank } from "../pg-helpers.js";
import { starteElternwaechter } from "./elternwaechter.mjs";
import { leseBestand, saeeBestand } from "./pglite-bestand.js";

const ROLLE = "hermes_dienst";
const NOETIGE_WIEDERHOLUNGEN = 2;

const anfrageBeobachter = new Set();

function anfragenBeobachtet(db) {
  const query = (text, werte, ...rest) => {
    for (const beobachter of anfrageBeobachter) beobachter(text, werte);
    return db.query(text, werte, ...rest);
  };
  return new Proxy(db, {
    get: (ziel, name) => (name === "query" ? query : Reflect.get(ziel, name)),
  });
}

function rundeAbwarten({ wert, fristMs }) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const gezaehlt = new Map();
  const frist = AbortSignal.timeout(fristMs);
  const beenden = () => {
    anfrageBeobachter.delete(beobachter);
    frist.removeEventListener("abort", fristAbgelaufen);
  };
  function beobachter(text, werte) {
    if (!Array.isArray(werte) || !werte.includes(wert)) return;
    const anzahl = (gezaehlt.get(text) ?? 0) + 1;
    gezaehlt.set(text, anzahl);
    if (anzahl < NOETIGE_WIEDERHOLUNGEN) return;
    beenden();
    resolve();
  }
  function fristAbgelaufen() {
    beenden();
    reject(new Error(`keine Anfrage mit ${wert} kam binnen ${fristMs} ms zum zweiten Mal`));
  }
  anfrageBeobachter.add(beobachter);
  frist.addEventListener("abort", fristAbgelaufen, { once: true });
  return promise;
}

async function rolleEinrichten(db) {
  await db.exec(`CREATE ROLE ${ROLLE} NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT USAGE, CREATE ON SCHEMA public TO ${ROLLE};
    GRANT ALL ON ALL TABLES IN SCHEMA public TO ${ROLLE};
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO ${ROLLE};
    SET ROLE ${ROLLE};`);
}

async function inEigenerSitzung(pool, arbeit) {
  const verbindung = await pool.connect();
  try {
    return await arbeit();
  } finally {
    verbindung.release();
  }
}

async function alsEigentuemer(db, arbeit) {
  await db.exec("RESET ROLE");
  try {
    return await arbeit();
  } finally {
    await db.exec(`SET ROLE ${ROLLE}`);
  }
}

function alsDienst(db, { mandant, text, werte }) {
  return db.transaction(async (transaktion) => {
    if (mandant !== undefined) await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [mandant]);
    const { rows } = await transaktion.query(text, werte);
    await transaktion.rollback();
    return { rows };
  });
}

const AUFTRAEGE = Object.freeze({
  sql: ({ db, pool }, { text, werte }) =>
    inEigenerSitzung(pool, () => alsEigentuemer(db, async () => ({ rows: (await db.query(text, werte)).rows }))),
  sqlAlsHermes: ({ db, pool }, auftrag) => inEigenerSitzung(pool, () => alsDienst(db, auftrag)),
  async abbild({ db, pool }, { datei }) {
    const { drainFlushes } = await import("../../src/store.js");
    await drainFlushes();
    const abzug = await inEigenerSitzung(pool, () => alsEigentuemer(db, () => db.dumpDataDir("none")));
    fs.writeFileSync(datei, Buffer.from(await abzug.arrayBuffer()));
    return datei;
  },
  async abschlussAbwarten() {
    const { warteAufOffeneAbrechnungen } = await import("../../src/telephony/call-finish.ts");
    await warteAufOffeneAbrechnungen();
  },
  async leseSpeicher({ db, pool }) {
    const { drainFlushes } = await import("../../src/store.js");
    await drainFlushes();
    return leseBestand(await inEigenerSitzung(pool, () => alsEigentuemer(db, () => db.clone())));
  },
  async uhrAnhalten() {
    const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
    steuereTestUhr({ art: "anhalten" });
  },
  async uhrVorstellen(_datenbank, { ms }) {
    const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
    steuereTestUhr({ art: "vorstellen", ms });
  },
  rundeAbwarten: (_datenbank, auftrag) => rundeAbwarten(auftrag),
});

function bediene(datenbank) {
  process.on("message", ({ id, art, ...auftrag }) => {
    AUFTRAEGE[art](datenbank, auftrag).then(
      (ergebnis) => process.send({ id, ergebnis }),
      (fehler) => process.send({ id, fehler: fehler.message }),
    );
  });
}

async function starten() {
  const bestellt = once(process, "message");
  process.send({ art: "wartet" });
  const [{ bestand }] = await bestellt;
  const db = await neueHermesDatenbank();
  await saeeBestand(db, bestand);
  await rolleEinrichten(db);
  poolAufPglite(anfragenBeobachtet(db));
  const server = await serverImportieren();
  bediene({ db, pool: new pg.Pool() });
  process.send({ art: "bereit", port: server.address().port });
}

starteElternwaechter({ sanft: true });

starten().catch((fehler) => {
  process.send({ art: "fehler", meldung: fehler.message }, () => process.exit(1));
});
