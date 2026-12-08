import { once } from "node:events";
import fs from "node:fs";
import pg from "pg";
import { poolAufPglite, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";
import { neueHermesDatenbank } from "../pg-helpers.js";
import { starteElternwaechter } from "./elternwaechter.mjs";
import { leseBestand, saeeBestand } from "./pglite-bestand.js";

const ROLLE = "hermes_dienst";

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

const testUhrLaden = async () => (await import("../../src/utils/zeitquelle.ts")).testUhr;

const AUFTRAEGE = Object.freeze({
  async uhrAnhalten() {
    (await testUhrLaden()).anhalten();
    return true;
  },
  async uhrVorstellen(_datenbank, { ms }) {
    (await testUhrLaden()).vorstellen(ms);
    return true;
  },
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
  poolAufPglite(db);
  const server = await serverImportieren();
  bediene({ db, pool: new pg.Pool() });
  process.send({ art: "bereit", port: server.address().port });
}

starteElternwaechter({ sanft: true });

process.once("SIGTERM", () => {
  import("../../src/utils/zeitquelle.ts").then((modul) => modul.testUhr.freigeben());
});

starten().catch((fehler) => {
  process.send({ art: "fehler", meldung: fehler.message }, () => process.exit(1));
});
