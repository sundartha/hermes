import assert from "node:assert/strict";
import { test } from "node:test";

import pg from "pg";

import { config } from "../../src/config.ts";
import { createPortalRunner } from "../../src/kundenkonto/eingang.ts";
import { echteDatenbank, mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { warteschlangeAnAdresse } from "../gemeinsam/pgboss-umgebung.js";
import { gibSystemLeser } from "../gemeinsam/system-leser.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { nameMitProzess } from "../gemeinsam/testdatenbank-namen.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const FRIST_SQL = "SELECT current_setting('statement_timeout') AS frist";
const VIER_SERVER = Object.freeze([
  () => import("../../src/store/eingang.js?server-1"),
  () => import("../../src/store/eingang.js?server-2"),
  () => import("../../src/store/eingang.js?server-3"),
  () => import("../../src/store/eingang.js?server-4"),
]);
const WARTENDE_ABWARTEN_SQL = `CREATE FUNCTION pg_temp.wartende_abwarten(erwartet int) RETURNS int LANGUAGE plpgsql AS $$
  DECLARE anzahl int; spaetestens timestamptz := clock_timestamp() + interval '20 seconds';
  BEGIN
    LOOP
      PERFORM pg_stat_clear_snapshot();
      SELECT count(*) INTO anzahl FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock';
      IF anzahl >= erwartet OR clock_timestamp() >= spaetestens THEN RETURN anzahl; END IF;
      PERFORM pg_sleep(0.01);
    END LOOP;
  END $$`;

const alsVerwaltung = (arbeit) => mitVerbindung(process.env[POSTGRES_VARIABLE], arbeit);

async function starteSpeicher(adresse, laden) {
  Object.assign(config.store, pgSpeicherKonfiguration(adresse));
  const speicher = await laden();
  await speicher.oeffneSpeicher();
  return speicher;
}

async function fristAuf(verbindung) {
  const { rows } = await verbindung.query(FRIST_SQL);
  return rows[0].frist;
}

const fristNeuerVerbindung = (adresse) => mitVerbindung(adresse, fristAuf);

async function rollenfristSetzen(verbindung, frist) {
  const { rows } = await verbindung.query("SELECT quote_ident(current_database()) AS name");
  await verbindung.query(`ALTER ROLE CURRENT_USER IN DATABASE ${rows[0].name} SET statement_timeout = '${frist}'`);
}

async function fristImHauptpool(_t, adresse, { createPgPoolRunner }) {
  const { runner, close } = await createPgPoolRunner(adresse);
  try {
    return await runner.withClient(fristAuf);
  } finally {
    await close();
  }
}

async function fristImPortalPool() {
  const runner = await createPortalRunner();
  try {
    return await runner.withClient(fristAuf);
  } finally {
    await runner._pool.end();
  }
}

async function fristInDerWarteschlange(t, adresse) {
  const queue = warteschlangeAnAdresse(t, adresse);
  await queue.start(["provision_number"]);
  return mitVerbindung(adresse, async (verbindung) => {
    await verbindung.query("CREATE TABLE frist_protokoll (frist text)");
    await verbindung.query(`CREATE FUNCTION frist_merken() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN INSERT INTO frist_protokoll VALUES (current_setting('statement_timeout')); RETURN NEW; END $$`);
    await verbindung.query("CREATE TRIGGER frist_merken BEFORE INSERT ON pgboss.job FOR EACH ROW EXECUTE FUNCTION frist_merken()");
    await queue.enqueue({ kind: "provision_number", payload: {}, idempotencyKey: "frist" });
    const { rows } = await verbindung.query("SELECT frist FROM frist_protokoll");
    return rows[0]?.frist;
  });
}

for (const [verbindungen, laden, fristLesen] of [
  ["des Hauptpools", () => import("../../src/store/eingang.js?hauptpool"), fristImHauptpool],
  ["des Portal-Pools", () => import("../../src/store/eingang.js?portal-pool"), fristImPortalPool],
  ["der Auftragswarteschlange", () => import("../../src/store/eingang.js?warteschlange"), fristInDerWarteschlange],
]) {
  test(`ist Hermes gestartet, bricht die Datenbank jede Abfrage ${verbindungen} nach 30 Sekunden ab`, ZEITGRENZE, async (t) => {
    const db = await echteDatenbankMitRolle(t);
    if (!db) return;
    const speicher = await starteSpeicher(db.adresse, laden);

    assert.equal(await fristLesen(t, db.adresse, speicher), "30s");
  });
}

test("setzen vier Server beim Start gleichzeitig die Abfragefrist, beendet sich keiner, und die Frist gilt", ZEITGRENZE, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  await starteSpeicher(db.adresse, () => import("../../src/store/eingang.js?migrationen-vorher"));
  const fremder = await db.verbinden();
  await fremder.query(WARTENDE_ABWARTEN_SQL);
  await rollenfristSetzen(fremder, "20s");
  await fremder.query("BEGIN");
  await fremder.query("LOCK TABLE pg_db_role_setting IN SHARE MODE");
  const beenden = t.mock.method(process, "exit", () => undefined);

  const meldungen = await fehlerausgabeVonAsync(async () => {
    const starts = VIER_SERVER.map((laden) => starteSpeicher(db.adresse, laden));
    await fremder.query("SELECT pg_temp.wartende_abwarten(4)");
    await fremder.query("COMMIT");
    await Promise.all(starts);
  });

  assert.deepEqual(meldungen, []);
  assert.equal(beenden.mock.callCount(), 0, "Server, die sich beim Start beendet haben");
  assert.equal(await fristNeuerVerbindung(db.adresse), "30s");
});

test("laeuft Hermes nach einer Wiederherstellung mit anderer Rolle und anderem Datenbanknamen, gilt die Abfragefrist nach dem naechsten Start auch dort", ZEITGRENZE, async (t) => {
  const alt = await echteDatenbankMitRolle(t);
  if (!alt) return;
  await starteSpeicher(alt.adresse, () => import("../../src/store/eingang.js?vor-der-wiederherstellung"));
  const neueDatenbank = `${nameMitProzess("test")}_Neu`;
  const neueRolle = `${nameMitProzess("test")}_Rolle`;
  const neu = new URL(alt.adresse);
  neu.pathname = `/${neueDatenbank}`;
  neu.username = neueRolle;
  try {
    await alsVerwaltung(async (verwaltung) => {
      await verwaltung.query(`CREATE ROLE "${neueRolle}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${neu.password}' IN ROLE ${alt.rolle}`);
      await gibSystemLeser(verwaltung, neueRolle);
      await verwaltung.query(`CREATE DATABASE "${neueDatenbank}" TEMPLATE ${new URL(alt.adresse).pathname.slice(1)} OWNER "${neueRolle}"`);
    });

    await starteSpeicher(neu.href, () => import("../../src/store/eingang.js?nach-der-wiederherstellung"));

    assert.equal(await fristNeuerVerbindung(neu.href), "30s");
  } finally {
    await alsVerwaltung(async (verwaltung) => {
      await verwaltung.query(`DROP DATABASE IF EXISTS "${neueDatenbank}" WITH (FORCE)`);
      await verwaltung.query(`DROP ROLE IF EXISTS "${neueRolle}"`);
    });
  }
});

test("kann Hermes die Abfragefrist beim Start nicht setzen, beendet es sich, statt ohne die Frist zu laufen", ZEITGRENZE, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const fremder = await db.verbinden();
  await fremder.query(WARTENDE_ABWARTEN_SQL);
  await rollenfristSetzen(fremder, "20s");
  await fremder.query("BEGIN");
  await rollenfristSetzen(fremder, "20s");
  const beenden = t.mock.method(process, "exit", () => undefined);

  const meldungen = await fehlerausgabeVonAsync(async () => {
    const start = starteSpeicher(db.adresse, () => import("../../src/store/eingang.js?frist-scheitert"));
    await fremder.query("SELECT pg_temp.wartende_abwarten(1)");
    await fremder.query("COMMIT");
    await start;
  });

  assert.deepEqual(beenden.mock.calls.map((aufruf) => aufruf.arguments), [[1]], "Exit-Codes beim Start");
  assert.match(meldungen.join("\n"), /\[store\] FATAL: /);
});

test("hat die Datenbank noch keine Abfragefrist und haelt eine andere Verbindung das Setzen beim Start auf, wartet Hermes darauf hoechstens 30 Sekunden", ZEITGRENZE, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const vorher = await fristNeuerVerbindung(db.adresse);
  const fremder = await db.verbinden();
  await fremder.query(WARTENDE_ABWARTEN_SQL);
  await fremder.query("BEGIN");
  await fremder.query("LOCK TABLE pg_db_role_setting IN SHARE MODE");
  const startWartet = fremder.query("SELECT pg_temp.wartende_abwarten(1) AS wartende");
  const { query } = pg.Client.prototype;
  let fristDerLaufendenAnweisung;
  const mitlesen = t.mock.method(pg.Client.prototype, "query", async function mitFrist(...angaben) {
    const { rows } = await query.call(this, FRIST_SQL);
    fristDerLaufendenAnweisung = rows[0].frist;
    return query.apply(this, angaben);
  });

  const start = starteSpeicher(db.adresse, () => import("../../src/store/eingang.js?ohne-frist-aufgehalten"));
  const { rows } = await startWartet;
  const fristBeimWarten = fristDerLaufendenAnweisung;
  mitlesen.mock.restore();
  await fremder.query("COMMIT");
  await start;

  assert.equal(vorher, "0", "Frist vor dem Setzen");
  assert.equal(rows[0].wartende, 1, "wartende Verbindungen");
  assert.equal(fristBeimWarten, "30s", "Frist der wartenden Anweisung");
});
