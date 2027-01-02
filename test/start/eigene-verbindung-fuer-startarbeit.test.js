import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { START_ROUTINE, START_SPERRE_NAMENSRAUM } from "../../src/begriffe/speicher.ts";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const OFFENE_VERBINDUNGEN_SQL = `SELECT count(*)::int AS offen FROM pg_stat_activity
  WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> ALL ($1::int[])`;
const NACH_DEM_TRENNEN_SQL = `CREATE FUNCTION pg_temp.offen_nach_dem_trennen(eigene int[]) RETURNS int LANGUAGE plpgsql AS $$
  DECLARE anzahl int; spaetestens timestamptz := clock_timestamp() + interval '5 seconds';
  BEGIN
    LOOP
      PERFORM pg_stat_clear_snapshot();
      SELECT count(*) INTO anzahl FROM pg_stat_activity
        WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> ALL (eigene);
      IF anzahl = 0 OR clock_timestamp() >= spaetestens THEN RETURN anzahl; END IF;
      PERFORM pg_sleep(0.01);
    END LOOP;
  END $$`;

async function leereDatenbank(t) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  Object.assign(config.store, pgSpeicherKonfiguration(db.adresse));
  const beobachter = await db.verbinden();
  const fremderServer = await db.verbinden();
  await beobachter.query(NACH_DEM_TRENNEN_SQL);
  const eigene = [beobachter.processID, fremderServer.processID];
  const zahl = async (sql) => {
    const { rows } = await beobachter.query(sql, [eigene]);
    return rows[0].offen;
  };
  return {
    beobachter,
    fremderServer,
    offeneVerbindungen: () => zahl(OFFENE_VERBINDUNGEN_SQL),
    offenNachDemTrennen: () => zahl("SELECT pg_temp.offen_nach_dem_trennen($1) AS offen"),
  };
}

test("startet Hermes, laeuft die Migration nicht ueber den Hauptpool, und danach ist ihre Verbindung geschlossen", ZEITGRENZE, async (t) => {
  const datenbank = await leereDatenbank(t);
  if (!datenbank) return;
  const speicher = await import("../../src/store/eingang.js?migration-gelingt");

  await speicher.oeffneSpeicher();

  assert.equal(speicher.poolZustand().offen, 0, "Verbindungen, die der Hauptpool fuer die Migration geoeffnet hat");
  assert.equal(await datenbank.offenNachDemTrennen(), 0, "Verbindungen, die Hermes 5 s nach der Migration noch offen hat");
});

test("scheitert die Migration beim Start, beendet sich Hermes und nennt die Datei, und die Verbindung der Migration ist geschlossen", ZEITGRENZE, async (t) => {
  const datenbank = await leereDatenbank(t);
  if (!datenbank) return;
  await (await import("../../src/store/eingang.js?vor-der-migration")).oeffneSpeicher();
  await datenbank.beobachter.query("UPDATE schema_migrations SET checksum = 'veraendert' WHERE version = 1");
  const beenden = t.mock.method(process, "exit", () => undefined);
  const speicher = await import("../../src/store/eingang.js?migration-scheitert");

  const meldungen = await fehlerausgabeVonAsync(() => speicher.oeffneSpeicher());

  assert.deepEqual(beenden.mock.calls.map((aufruf) => aufruf.arguments), [[1]]);
  assert.match(meldungen.join("\n"), /0001_\w+\.sql/);
  assert.equal(await datenbank.offenNachDemTrennen(), 0, "Verbindungen, die Hermes 5 s nach der gescheiterten Migration noch offen hat");
});

test("lehnt die Datenbank eine Migration beim Start ab, beendet sich Hermes mit Exit 1 und nennt Datei und Grund", ZEITGRENZE, async (t) => {
  const datenbank = await leereDatenbank(t);
  if (!datenbank) return;
  await (await import("../../src/store/eingang.js?vor-der-ablehnung")).oeffneSpeicher();
  const sql = (text, werte) => datenbank.beobachter.query(text, werte);
  await sql("DELETE FROM schema_migrations WHERE version = 2");
  const stoerung = await stoereDatenbank(t, sql, { tabelle: "schema_migrations", bei: "INSERT" });
  const beenden = t.mock.method(process, "exit", () => undefined);
  const speicher = await import("../../src/store/eingang.js?migration-abgelehnt");

  const meldungen = await fehlerausgabeVonAsync(() => speicher.oeffneSpeicher());

  await stoerung.beheben();
  assert.deepEqual(beenden.mock.calls.map((aufruf) => aufruf.arguments), [[1]]);
  const erwartet = `Migration fehlgeschlagen (0002_versionstabelle.sql): ${stoerung.meldung}`;
  assert.ok(meldungen.join("\n").includes(erwartet), `erwartet: ${erwartet}\nerhalten: ${meldungen.join("\n")}`);
});

test("arbeitet Hermes unter der Startsperre, haelt sie keine Verbindung des Hauptpools fest, und danach ist ihre eigene geschlossen", ZEITGRENZE, async (t) => {
  const datenbank = await leereDatenbank(t);
  if (!datenbank) return;
  const speicher = await import("../../src/store/eingang.js?sperre-frei");
  await speicher.oeffneSpeicher();

  const lauf = await speicher.mitStartSperre(START_ROUTINE.HEILUNG, async () => ({
    imHauptpool: speicher.poolZustand().offen,
    insgesamt: await datenbank.offeneVerbindungen(),
  }));

  assert.deepEqual(lauf, { uebersprungen: false, ergebnis: { imHauptpool: 0, insgesamt: 1 } });
  assert.equal(await datenbank.offenNachDemTrennen(), 0, "Verbindungen, die Hermes 5 s nach der Arbeit noch offen hat");
});

test("scheitert die Arbeit unter der Startsperre, erfaehrt der Aufrufer den Grund, und die Verbindung der Sperre ist geschlossen", ZEITGRENZE, async (t) => {
  const datenbank = await leereDatenbank(t);
  if (!datenbank) return;
  const speicher = await import("../../src/store/eingang.js?arbeit-scheitert");
  await speicher.oeffneSpeicher();

  const lauf = speicher.mitStartSperre(START_ROUTINE.HEILUNG, async () => {
    throw new Error("Heilung gescheitert");
  });

  await assert.rejects(lauf, { message: "Heilung gescheitert" });
  assert.equal(await datenbank.offenNachDemTrennen(), 0, "Verbindungen, die Hermes 5 s nach der gescheiterten Arbeit noch offen hat");
});

test("haelt ein anderer Server die Startsperre, ueberspringt Hermes die Arbeit und schliesst seine Verbindung", ZEITGRENZE, async (t) => {
  const datenbank = await leereDatenbank(t);
  if (!datenbank) return;
  await datenbank.fremderServer.query("SELECT pg_advisory_lock($1, $2)", [START_SPERRE_NAMENSRAUM, START_ROUTINE.HEILUNG]);
  const speicher = await import("../../src/store/eingang.js?sperre-besetzt");
  await speicher.oeffneSpeicher();

  const lauf = await speicher.mitStartSperre(START_ROUTINE.HEILUNG, async () => "geheilt");

  assert.deepEqual(lauf, { uebersprungen: true });
  assert.equal(await datenbank.offenNachDemTrennen(), 0, "Verbindungen, die Hermes 5 s nach dem Ueberspringen noch offen hat");
});
