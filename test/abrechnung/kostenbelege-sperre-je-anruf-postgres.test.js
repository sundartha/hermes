import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import pg from "pg";

import { REIFE } from "../../src/begriffe/abrechnung.ts";
import { KOSTENART } from "../../src/begriffe/kostenarten.ts";
import { makePgStore, warteBis } from "../pg-helpers.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { postgresVorhanden, seedeMandant } from "../anrufe/hermes-mit-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HALTEPUNKT = 8534;
const MANDANT = Object.freeze({ id: "tenant_beleg_sperre", sub: "sub-beleg-sperre", e164: "+4930555008534" });
const SIP = KOSTENART.TELNYX_SIP;

const HALTEFUNKTION_SQL = `CREATE FUNCTION warte_am_haltepunkt() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN PERFORM pg_advisory_xact_lock(${HALTEPUNKT}); RETURN NEW; END $$`;
const haltVorDemBelegSql = (callId) => `CREATE TRIGGER halt_vor_dem_beleg BEFORE INSERT OR UPDATE ON call_cost_evidence
  FOR EACH ROW WHEN (NEW.call_id = '${callId}') EXECUTE FUNCTION warte_am_haltepunkt()`;
const AM_HALTEPUNKT_SQL = `SELECT count(*)::int AS anzahl FROM pg_locks WHERE locktype = 'advisory'
  AND objid = ${HALTEPUNKT} AND NOT granted
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;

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

async function anrufAnlegen(speicher, ziel) {
  const { id } = speicher.createCall({ direction: "outbound", from: MANDANT.e164, to: ziel, tenantId: MANDANT.id });
  await speicher.persistCall(id);
  await speicher.drainFlushes();
  return id;
}

function verfolge(arbeit) {
  const lauf = { fertig: false, ereignisse: new EventEmitter() };
  lauf.ergebnis = arbeit.finally(() => {
    lauf.fertig = true;
    lauf.ereignisse.emit("aenderung", "fertig");
  });
  lauf.ergebnis.catch(() => {});
  return lauf;
}

const belegt = (callId, betrag) => ({ callId, traeger: SIP, reife: REIFE.BELEGT, betragMikroCents: betrag, waehrung: "EUR", quelle: "test" });
const gelesen = async (speicher, callId) =>
  (await speicher.callCostEvidence(callId)).map((zeile) => [zeile.traeger, zeile.reife, zeile.betragMikroCents]);

test(
  "Hängt der Kostenbeleg eines Anrufs in der Datenbank, wird der Kostenbeleg eines anderen Anrufs trotzdem sofort gebucht, und der hängende danach auch",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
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
      const speicher = await oeffneSpeicher(pool);
      const anrufA = await anrufAnlegen(speicher, "+4915112348534");
      const anrufB = await anrufAnlegen(speicher, "+4915112348535");
      await sql(HALTEFUNKTION_SQL);
      await sql(haltVorDemBelegSql(anrufA));
      await sql("SELECT pg_advisory_lock($1)", [HALTEPUNKT]);

      const a = verfolge(speicher.recordCallCostEvidence(belegt(anrufA, 111)));
      await warteBis(t, { quellen: [sperren, a.ereignisse] }, async () =>
        a.fertig || (Boolean(await sperren.lesen()) && (await sql(AM_HALTEPUNKT_SQL)).rows[0].anzahl === 1));
      assert.equal(a.fertig, false, "der Beleg für A sollte am Haltepunkt hängen, ist aber schon fertig");

      const b = verfolge(speicher.recordCallCostEvidence(belegt(anrufB, 222)));
      await warteBis(t, { quellen: [a.ereignisse, b.ereignisse] }, () => a.fertig || b.fertig);
      assert.equal(a.fertig, false, "der Beleg für B wurde erst fertig, nachdem der hängende Beleg für A aufgegeben hat: B wartete auf A");
      await b.ergebnis;
      assert.deepEqual(await gelesen(speicher, anrufB), [[SIP, REIFE.BELEGT, 222]]);

      await sql("SELECT pg_advisory_unlock($1)", [HALTEPUNKT]);
      await a.ergebnis;
      assert.deepEqual(await gelesen(speicher, anrufA), [[SIP, REIFE.BELEGT, 111]]);
    } finally {
      await verwaltung.end();
      await pool.end();
    }
  },
);
