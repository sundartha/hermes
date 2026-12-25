import { mock } from "node:test";

import { aufraeumenVormerken, datenbankAdresse, neuePglite, pgliteSocketServer, vorlage } from "../pglite-helfer.js";
import { echteDatenbank } from "./echtes-postgres.js";
import { echteDatenbankMitRolle } from "./test-rolle.js";

const STRYKER_VARIABLE = "__STRYKER_ACTIVE_MUTANT__";
const VORLAGENDATENBANK = /hermes_\w+/;
const offene = [];
const nachDemTest = [];
const TESTKONTEXT = { after: (aufgabe) => nachDemTest.push(aufgabe), diagnostic: () => undefined, skip: () => undefined };

const VERGLEICHSABFRAGEN = [
  "SELECT 1::int4 AS i4, 5::int8 AS i8, 9007199254740993::int8 AS gross, 1.50::numeric AS num, 2.5::float8 AS f8",
  "SELECT true AS ja, NULL::text AS nichts, 'x'::text AS t, '\\x0aff'::bytea AS b",
  "SELECT '2026-03-01'::date AS d, '2026-03-01 10:00:00.123+00'::timestamptz AS tz, '2026-03-01 10:00:00'::timestamp AS ohne_zone",
  "SELECT '{\"a\":[1]}'::jsonb AS j, ARRAY['a','b c',NULL]::text[] AS worte, ARRAY[1,2]::int8[] AS zahlen, ARRAY[]::text[] AS leer",
  "SELECT extract(timezone FROM now())::int AS versatz, 'a' < 'B' AS sortierung",
];

async function ersterWert(db, text) {
  const { rows } = await db.query(text, [], { rowMode: "array" });
  return rows[0][0];
}

const benannt = (db) => ersterWert(db, "SELECT current_database()");

async function vergleichswerte(db) {
  const ergebnisse = [];
  for (const text of VERGLEICHSABFRAGEN) ergebnisse.push(await db.query(text));
  ergebnisse.push(await db.exec("CREATE TABLE probe (id int PRIMARY KEY, wert text); INSERT INTO probe VALUES (1, 'a'), (2, 'b'); UPDATE probe SET wert = 'c'; SELECT id FROM probe ORDER BY id"));
  ergebnisse.push(await db.query("SELECT id, wert FROM probe WHERE id = $1", [2], { rowMode: "array" }));
  ergebnisse.push(await db.sql`SELECT wert FROM probe WHERE id = ${1} AND wert = ${"c"}`);
  ergebnisse.push(await db.query("DELETE FROM probe WHERE id = $1", [2]));
  return ergebnisse.map((ergebnis) => [ergebnis].flat().map(({ rows, fields, affectedRows }) => ({ rows, fields, affectedRows })));
}

const zeilen = (db) => ersterWert(db, "SELECT count(*)::int FROM probe");

async function transaktionen(db) {
  await db.exec("CREATE TABLE probe (wert int)");
  const zwischenstaende = {};
  let gleichzeitig;
  await db.transaction(async (transaktion) => {
    await transaktion.query("INSERT INTO probe VALUES (1)");
    gleichzeitig = zeilen(db);
    await transaktion.query("INSERT INTO probe VALUES (2)");
  });
  zwischenstaende.waehrenddessen = await gleichzeitig;
  await db.transaction(async (transaktion) => {
    await transaktion.query("INSERT INTO probe VALUES (3)");
    await transaktion.rollback();
    zwischenstaende.beendet = transaktion.closed;
  });
  zwischenstaende.nachRollback = await zeilen(db);
  zwischenstaende.fehler = await meldungVon(() =>
    db.transaction(async (transaktion) => {
      await transaktion.query("INSERT INTO probe VALUES (4)");
      throw new Error("Absicht");
    }),
  );
  zwischenstaende.nachFehler = await zeilen(db);
  return zwischenstaende;
}

async function meldungVon(arbeit) {
  try {
    await arbeit();
    return null;
  } catch (fehler) {
    return fehler.message;
  }
}

async function ausVorlage({ name, tabelle, teile, mutant }) {
  if (mutant) process.env[STRYKER_VARIABLE] = "1";
  else delete process.env[STRYKER_VARIABLE];
  const abbild = await vorlage(name, (db) => db.exec(`CREATE TABLE ${tabelle} (wert int)`), teile);
  const db = await aufraeumenVormerken()(abbild);
  offene.push(db);
  const { rows } = await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
  const [vorlagendatenbank] = VORLAGENDATENBANK.exec(await abbild.text()) ?? ["keine Vorlagendatenbank"];
  return { vorlage: vorlagendatenbank, datenbank: await benannt(db), tabellen: rows.map(({ tablename }) => tablename) };
}

const ZEITEN_SQL = `INSERT INTO zeitprobe DEFAULT VALUES RETURNING
  (extract(epoch FROM now()) * 1000)::float8 AS jetzt,
  (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS uhr,
  (extract(epoch FROM angelegt) * 1000)::float8 AS spaltenwert,
  (extract(epoch FROM jetzt_mit_suchpfad()) * 1000)::float8 AS in_funktion`;

const zeitenLesen = async (db) => (await db.query(ZEITEN_SQL)).rows[0];

async function zeitprobeAnlegen(db) {
  await db.exec(`CREATE TABLE zeitprobe (angelegt timestamptz DEFAULT now());
    CREATE FUNCTION jetzt_mit_suchpfad() RETURNS timestamptz LANGUAGE plpgsql SET search_path = public, pg_temp AS $$ BEGIN RETURN now(); END $$;`);
}

async function mitGestellterUhr(ms, arbeit) {
  mock.timers.enable({ apis: ["Date"], now: ms });
  try {
    return await arbeit((neu) => mock.timers.setTime(neu));
  } finally {
    mock.timers.reset();
  }
}

async function verstellteUhr(db, { ms, spaeterMs }) {
  await zeitprobeAnlegen(db);
  const [gestellt, vorgestellt] = await mitGestellterUhr(ms, async (stellen) => {
    const zuerst = await zeitenLesen(db);
    stellen(spaeterMs);
    return [zuerst, await zeitenLesen(db)];
  });
  return { gestellt, vorgestellt, zurueckgestellt: await zeitenLesen(db) };
}

async function uhrInTransaktion(db, { ms, spaeterMs }) {
  await zeitprobeAnlegen(db);
  return mitGestellterUhr(ms, async (stellen) => {
    const innen = await db.transaction(async (transaktion) => {
      await transaktion.exec("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
      stellen(spaeterMs);
      return zeitenLesen(transaktion);
    });
    await db.exec("BEGIN");
    const ausloeser = await meldungVon(() => db.query("SELECT 1 / 0"));
    const abgebrochen = await meldungVon(() => db.query("SELECT 1"));
    await db.exec("ROLLBACK");
    return { innen, ausloeser, abgebrochen, danach: await zeitenLesen(db) };
  });
}

async function hermesImKind() {
  const { starteHermesAufPglite } = await import("../pg-helpers.js");
  const hermes = await starteHermesAufPglite();
  try {
    const { rows } = await hermes.sql("SELECT current_database() AS datenbank");
    return rows[0].datenbank;
  } finally {
    await hermes.stop();
  }
}

async function speicherDesKindesLesen() {
  const { HERMES_VERBINDUNGEN, starteHermesAufPglite } = await import("../pg-helpers.js");
  const hermes = await starteHermesAufPglite();
  try {
    await hermes.leseSpeicher();
    const { rows } = await hermes.sql(
      `SELECT datname AS datenbank, (SELECT count(*)::int FROM pg_stat_activity WHERE datid = pg_database.oid AND backend_type = 'client backend' AND application_name <> $2) AS verbindungen
       FROM pg_database WHERE datname LIKE $1`,
      [`hermes_pg_${process.pid}_%`, HERMES_VERBINDUNGEN],
    );
    const [{ datenbank }] = (await hermes.sql("SELECT current_database() AS datenbank")).rows;
    return { datenbank, vorhanden: rows };
  } finally {
    await hermes.stop();
  }
}

const SITZUNG_SQL = "SELECT current_user::text AS rolle, current_setting('app.current_tenant') AS mandant, current_setting('statement_timeout') AS abfragefrist, current_setting('lock_timeout') AS sperrfrist";

async function ausAbbild(abbild) {
  const db = await aufraeumenVormerken()(abbild);
  offene.push(db);
  return db;
}

const KOPIERWEGE = {
  clone: (db) => db.clone(),
  dumpDataDir: async (db) => ausAbbild(await db.dumpDataDir("none")),
};

async function kopieren(db, { rolle, weg }) {
  await db.exec(`CREATE TABLE probe (wert int); INSERT INTO probe VALUES (1); CREATE ROLE ${rolle} NOLOGIN; GRANT ALL ON probe TO ${rolle};
    SET ROLE ${rolle}; SET app.current_tenant = 'mandant-a'; SET statement_timeout = '61s'; SET lock_timeout = '7s'`);
  const kopierend = KOPIERWEGE[weg](db);
  const waehrenddessen = db.query("INSERT INTO probe VALUES (2)");
  const kopie = await kopierend;
  if (!offene.includes(kopie)) offene.push(kopie);
  await waehrenddessen;
  await kopie.exec("INSERT INTO probe VALUES (3), (4)");
  return { original: await zeilen(db), kopie: await zeilen(kopie), sitzung: (await db.query(SITZUNG_SQL)).rows[0] };
}

async function kopierenVerweigert(db, { weg }) {
  await db.exec("CREATE TABLE probe (wert int); BEGIN; INSERT INTO probe VALUES (1)");
  const transaktion = await meldungVon(() => KOPIERWEGE[weg](db));
  await db.exec("COMMIT");
  await db.query("SELECT pg_advisory_lock(8634)");
  const sperre = await meldungVon(() => KOPIERWEGE[weg](db));
  const { rows } = await db.query("SELECT pg_advisory_unlock(8634) AS gehalten");
  return { transaktion, geschrieben: await zeilen(db), sperre, nochGehalten: rows[0].gehalten };
}

const datenbankIn = ({ adresse }) => new URL(adresse).pathname.slice(1);

const AUFTRAEGE = {
  async echteDatenbank() {
    const db = await echteDatenbank(TESTKONTEXT);
    await db.verbinden();
    return { datenbank: datenbankIn(db) };
  },
  async echteDatenbankMitRolle() {
    const db = await echteDatenbankMitRolle(TESTKONTEXT);
    return { datenbank: datenbankIn(db), rolle: db.rolle };
  },
  kopieren: (angaben) => kopieren(offene.at(-1), angaben),
  kopierenVerweigert: (angaben) => kopierenVerweigert(offene.at(-1), angaben),
  abbild: async () => new Uint8Array(await (await offene.at(-1).dumpDataDir("none")).arrayBuffer()),
  abbildOeffnen: async ({ inhalt }) => benannt(await ausAbbild(new Blob([inhalt]))),
  speicherDesKindesLesen,
  hermesImKind,
  verstellteUhr: (angaben) => verstellteUhr(offene.at(-1), angaben),
  uhrInTransaktion: (angaben) => uhrInTransaktion(offene.at(-1), angaben),
  ausfuehren: async ({ text }) => (await offene.at(-1).exec(text)).map(({ rows }) => rows),
  ausVorlage,
  async oeffnen() {
    const db = await neuePglite();
    offene.push(db);
    return benannt(db);
  },
  abfragen: async ({ text, werte }) => (await offene.at(-1).query(text, werte)).rows,
  vergleichswerte: () => vergleichswerte(offene.at(-1)),
  transaktionen: () => transaktionen(offene.at(-1)),
  async schliessen() {
    const db = offene.pop();
    const vorher = db.closed;
    await Promise.all([db.close(), db.close()]);
    return { vorher, nachher: db.closed, danach: await meldungVon(() => db.query("SELECT 1")) };
  },
  async abgelehnt({ befehl }) {
    const db = offene.at(-1);
    return [await meldungVon(() => db.exec(befehl)), await meldungVon(() => db.transaction((transaktion) => transaktion.query(befehl)))];
  },
  async adresseFuerAndereProzesse() {
    const { adresse, schliessen } = await datenbankAdresse(offene.at(-1));
    await schliessen();
    return adresse;
  },
  async ohnePostgres() {
    const db = offene.at(-1);
    return meldungVon(() => pgliteSocketServer(db));
  },
  async beenden() {
    await Promise.all(offene.map((db) => db.close()));
    for (const aufgabe of nachDemTest) await aufgabe();
  },
};

process.on("message", async ({ id, art, ...angaben }) => {
  try {
    process.send({ id, ergebnis: await AUFTRAEGE[art](angaben) });
  } catch (fehler) {
    process.send({ id, fehler: fehler.stack });
  }
  if (art === "beenden") process.disconnect();
});
process.send({ bereit: true });
