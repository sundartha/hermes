import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import pg from "pg";

import { makePgStore, warteBis } from "../pg-helpers.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { postgresVorhanden, seedeMandant } from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HALTEPUNKT = 5718;
const MANDANT = Object.freeze({ id: "tenant_h7c3_flush", sub: "sub-h7c3-flush", e164: "+4930555000343" });
const ZIEL = "+4915112340943";
const GESPRAECH = Object.freeze([
  ["agent", "Guten Tag, hier ist die KI-Assistentin von Mandant Test."],
  ["caller", "Ja, bitte sehr, worum geht es?"],
  ["agent", "Ich moechte einen Termin am Donnerstag vereinbaren."],
  ["caller", "Donnerstag um zehn Uhr passt."],
  ["agent", "Vielen Dank, auf Wiederhoeren."],
]);
const ALLES_GELOESCHT = Object.freeze({ anrufe: 0, zeilen: 0 });

const HALTEFUNKTION_SQL = `CREATE FUNCTION warte_am_haltepunkt() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN PERFORM pg_advisory_xact_lock(${HALTEPUNKT}); RETURN NEW; END $$`;
const VOR_DEM_SCHREIBEN_SQL = `CREATE TRIGGER halt_vor_dem_schreiben BEFORE INSERT OR UPDATE ON call
  FOR EACH ROW EXECUTE FUNCTION warte_am_haltepunkt()`;
const NACH_DEM_LOESCHEN_SQL = `CREATE TRIGGER halt_nach_dem_loeschen AFTER DELETE ON call
  FOR EACH ROW EXECUTE FUNCTION warte_am_haltepunkt()`;
const AM_HALTEPUNKT_SQL = `SELECT count(*)::int AS anzahl FROM pg_locks WHERE locktype = 'advisory'
  AND objid = ${HALTEPUNKT} AND NOT granted
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
const AN_ZEILENSPERRE_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event <> 'advisory'`;
const BESTAND_SQL = `SELECT
  (SELECT count(*)::int FROM call WHERE id = $1) AS anrufe,
  (SELECT count(*)::int FROM transcript_segment WHERE call_id = $1) AS zeilen`;

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function oeffneSpeicher(pool) {
  const speicher = makePgStore({
    withClient: async (arbeit) => {
      const client = await pool.connect();
      try {
        return await arbeit({ query: (text, werte) => client.query(text, werte), exec: (text) => client.query(text) });
      } finally {
        client.release();
      }
    },
  });
  await speicher.init();
  await speicher.drainFlushes();
  return speicher;
}

async function beendeterAnruf(speicher) {
  const anruf = speicher.createCall({ direction: "outbound", from: MANDANT.e164, to: ZIEL, tenantId: MANDANT.id });
  for (const [rolle, text] of GESPRAECH) await speicher.addTranscript(anruf.id, rolle, text);
  await speicher.endCallRecord(anruf.id, "completed");
  await speicher.save();
  await speicher.drainFlushes();
  return anruf.id;
}

function verfolge(arbeit) {
  const lauf = { fertig: false, ereignisse: new EventEmitter() };
  lauf.ergebnis = arbeit.finally(() => {
    lauf.fertig = true;
    lauf.ereignisse.emit("aenderung", "fertig");
  });
  return lauf;
}

const anzahl = async (sql, abfrage) => (await sql(abfrage)).rows[0].anzahl;
const bestand = async (sql, callId) => (await sql(BESTAND_SQL, [callId])).rows[0];
const trageZusammenfassungNach = async (speicher, callId, summary) => speicher.recordProviderCallResult(callId, { summary });

async function haeltAn(t, { sql, sperren }) {
  await warteBis(t, { quellen: [sperren] }, async () => Boolean(await sperren.lesen()) && (await anzahl(sql, AM_HALTEPUNKT_SQL)) === 1);
}

async function fertigOderBlockiert(t, { sql, sperren }, lauf) {
  await warteBis(t, { quellen: [sperren, lauf.ereignisse] }, async () => Boolean(await sperren.lesen()) && (lauf.fertig || (await anzahl(sql, AN_ZEILENSPERRE_SQL)) > 0));
}

async function mitBeendetemAnruf(t, lauf) {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const db = await echteDatenbankMitRolle(t);
  const sperren = await sperrAenderungen(t, db.adresse);
  const pool = new pg.Pool({ connectionString: db.adresse });
  pool.on("error", () => {});
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const sql = (text, werte) => verwaltung.query(text, werte);
  try {
    await oeffneSpeicher(pool);
    await seedeMandant(sql, MANDANT);
    const schreiber = await oeffneSpeicher(pool);
    const callId = await beendeterAnruf(schreiber);
    const loescher = await oeffneSpeicher(pool);
    assert.deepEqual(await bestand(sql, callId), { anrufe: 1, zeilen: GESPRAECH.length });
    await sql(HALTEFUNKTION_SQL);
    await sql("SELECT pg_advisory_lock($1)", [HALTEPUNKT]);
    const gibFrei = () => sql("SELECT pg_advisory_unlock($1)", [HALTEPUNKT]);
    await lauf({ schreiber, loescher, callId, sql, sperren, gibFrei });
  } finally {
    await verwaltung.end();
    await pool.end();
  }
}

async function loescheWaehrendDesSchreibens(t, { schreiber, loescher, callId, sql, sperren, gibFrei }) {
  await sql(VOR_DEM_SCHREIBEN_SQL);
  const schreiben = verfolge(trageZusammenfassungNach(schreiber, callId, "Nachgetragen"));
  await haeltAn(t, { sql, sperren });
  const loeschung = verfolge(loescher.eraseTenantData(MANDANT.id));
  await fertigOderBlockiert(t, { sql, sperren }, loeschung);
  await gibFrei();
  const entfernt = await loeschung.ergebnis;
  await schreiben.ergebnis;
  await schreiber.drainFlushes();
  await loescher.drainFlushes();
  return entfernt;
}

test(
  "H7C3-LOESCHUNG-IM-SCHREIBLAUF: loescht ein anderer Prozess die Mandantendaten, waehrend der beendete Anruf gerade neu geschrieben wird, bleiben weder Anruf noch Zeilen in der Datenbank",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    await mitBeendetemAnruf(t, async (lage) => {
      const { schreiber, callId, sql } = lage;
      await loescheWaehrendDesSchreibens(t, lage);
      assert.deepEqual(await bestand(sql, callId), ALLES_GELOESCHT);
      await trageZusammenfassungNach(schreiber, callId, "Noch spaeter");
      await schreiber.drainFlushes();
      assert.deepEqual(await bestand(sql, callId), ALLES_GELOESCHT);
      assert.equal(await schreiber.leseCallAusDatenbank(callId), null);
    });
  },
);

test(
  "H7C3-LOESCHUNG-ZAEHLUNG: die Loeschung waehrend eines offenen Schreiblaufs meldet den Anruf und alle bis dahin geschriebenen Zeilen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    await mitBeendetemAnruf(t, async (lage) => {
      const entfernt = await loescheWaehrendDesSchreibens(t, lage);
      assert.equal(entfernt.calls, 1);
      assert.equal(entfernt.transcriptSegments, GESPRAECH.length);
    });
  },
);

test(
  "H7C3-SCHREIBLAUF-IN-DER-LOESCHUNG: wird der beendete Anruf neu geschrieben, waehrend die Loeschung noch nicht festgeschrieben ist, kehrt er nicht in die Datenbank zurueck",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    await mitBeendetemAnruf(t, async ({ schreiber, loescher, callId, sql, sperren, gibFrei }) => {
      await sql(NACH_DEM_LOESCHEN_SQL);
      const loeschung = verfolge(loescher.eraseTenantData(MANDANT.id));
      await haeltAn(t, { sql, sperren });
      const schreiblauf = verfolge(trageZusammenfassungNach(schreiber, callId, "Nachgetragen"));
      await fertigOderBlockiert(t, { sql, sperren }, schreiblauf);
      await gibFrei();
      await loeschung.ergebnis;
      await schreiblauf.ergebnis;
      await schreiber.drainFlushes();
      await loescher.drainFlushes();
      assert.deepEqual(await bestand(sql, callId), ALLES_GELOESCHT);
      assert.equal(await schreiber.leseCallAusDatenbank(callId), null);
    });
  },
);
