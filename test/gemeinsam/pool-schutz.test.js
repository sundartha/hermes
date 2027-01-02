import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import pg from "pg";

import { hauptPoolOptionen, portalPoolOptionen } from "../../src/utils/pg-pool.ts";
import { poolAufTestdatenbank } from "../abrechnung/server-mit-testdatenbank.js";
import { neueTestdatenbank } from "../testdatenbank.js";
import { MIGRATION } from "./kunden-indizes.js";
import { echteDatenbank } from "./postgres-datenbank.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";

const ZEITGRENZE_MS = 120_000;
const ABFRAGE_ABGEBROCHEN = "57014";
const UNERREICHBAR = "postgres://postgres@127.0.0.1:1/postgres";

class VerbindungOhneNetz extends EventEmitter {
  connect(fertig) {
    process.nextTick(fertig);
  }

  isConnected() {
    return true;
  }

  query() {
    return Promise.resolve({ rows: [] });
  }

  end(fertig) {
    if (fertig) process.nextTick(fertig);
  }
}

function eineRundeDerEreignisschleife() {
  return new Promise((fertig) => {
    setImmediate(fertig);
  });
}

for (const { name, optionenAn, hoechstzahl } of [
  { name: "Hauptpool", optionenAn: hauptPoolOptionen, hoechstzahl: 6 },
  { name: "Portal-Pool", optionenAn: portalPoolOptionen, hoechstzahl: 10 },
]) {
  test(`Der ${name} gibt ${hoechstzahl} Verbindungen sofort her, die nächste Anfrage bekommt nach 10 Sekunden einen Fehler, statt zu hängen`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const pool = new pg.Pool(optionenAn(UNERREICHBAR, { Client: VerbindungOhneNetz }));
    const vergeben = [];
    const ausgaenge = [];
    const anfragen = () =>
      pool.connect().then(
        (verbindung) => vergeben.push(verbindung),
        (fehler) => ausgaenge.push(fehler.message),
      );
    for (let anfrage = 0; anfrage <= hoechstzahl; anfrage += 1) void anfragen();
    try {
      t.mock.timers.tick(9_999);
      await eineRundeDerEreignisschleife();
      assert.deepEqual({ vergeben: vergeben.length, ausgaenge }, { vergeben: hoechstzahl, ausgaenge: [] });
      t.mock.timers.tick(1);
      await eineRundeDerEreignisschleife();
      assert.deepEqual(ausgaenge, ["timeout exceeded when trying to connect"]);
    } finally {
      vergeben.forEach((verbindung) => verbindung.release());
      await pool.end();
    }
  });
}

for (const [name, optionenAn] of [
  ["Hauptpool", hauptPoolOptionen],
  ["Portal-Pool", portalPoolOptionen],
]) {
  test(`Echtes Postgres: läuft eine Abfrage im ${name} länger als die Frist der Datenbankrolle, bricht die Datenbank sie ab`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const verwaltung = await db.verbinden();
    const datenbank = new URL(db.adresse).pathname.slice(1);
    await verwaltung.query(`ALTER ROLE CURRENT_USER IN DATABASE ${datenbank} SET statement_timeout = '30ms'`);
    const pool = new pg.Pool(optionenAn(db.adresse));
    pool.on("error", () => undefined);
    try {
      await assert.rejects(pool.query("SELECT pg_sleep(2)"), { code: ABFRAGE_ABGEBROCHEN });
    } finally {
      await pool.end();
    }
  });
}

const FRIST_MERKEN = [
  "CREATE TABLE frist_protokoll (frist text)",
  "CREATE FUNCTION frist_merken() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO frist_protokoll VALUES (current_setting('statement_timeout')); RETURN NEW; END $$",
  "CREATE TRIGGER frist_merken BEFORE INSERT OR UPDATE ON tenant FOR EACH ROW EXECUTE FUNCTION frist_merken()",
];

async function speicherStartenAuf(db, starten) {
  Object.assign(process.env, pgSpeicherUmgebung(UNERREICHBAR));
  const echterPool = pg.Pool;
  poolAufTestdatenbank(db);
  try {
    await starten();
  } finally {
    pg.Pool = echterPool;
  }
}

async function fristenBeimStartOhnePostgres() {
  const db = await neueTestdatenbank();
  await speicherStartenAuf(db, () => import("../../src/store/eingang.ts?startfrist-schema").then(oeffneSpeicherAn));
  for (const anweisung of FRIST_MERKEN) await db.query(anweisung);
  await db.query("SET statement_timeout = 0");
  await db.query("DELETE FROM schema_migrations WHERE name = $1", [MIGRATION.name]);
  await speicherStartenAuf(db, () => import("../../src/store/eingang.ts?startfrist-protokoll").then(oeffneSpeicherAn));
  const gemerkt = await db.query("SELECT frist FROM frist_protokoll");
  const sitzung = await db.query("SHOW statement_timeout");
  return {
    waehrendStart: gemerkt.rows.map((zeile) => zeile.frist),
    nachStart: sitzung.rows[0].statement_timeout,
  };
}

test("Beim Start des Speichers darf eine Abfrage fünf Minuten laufen, auch nach einer Migration ohne Transaktion, danach wieder dreißig Sekunden", async () => {
  const { waehrendStart, nachStart } = await fristenBeimStartOhnePostgres();
  assert.ok(waehrendStart.length > 0);
  assert.deepEqual([...new Set(waehrendStart)], ["5min"]);
  assert.equal(nachStart, "30s");
});
