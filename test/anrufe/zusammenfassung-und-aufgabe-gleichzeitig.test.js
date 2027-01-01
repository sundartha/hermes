import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import pg from "pg";

import { makePgStore, warteBis } from "../pg-helpers.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { postgresVorhanden, seedeMandant } from "./hermes-mit-postgres.js";


const ZEITGRENZE_MS = 120_000;
const MANDANT = Object.freeze({ id: "tenant_8555_gleichzeitig", sub: "sub-8555-gleichzeitig", e164: "+4930555008555" });
const ZIEL = "+4915112348555";
const GESPRAECH = Object.freeze([
  ["agent", "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Mandant Test."],
  ["caller", "Praxis Dr. Beispiel, Dienstag 14 Uhr passt."],
  ["agent", "Danke, dann ist Dienstag 14 Uhr eingetragen."],
]);
const ZUSAMMENFASSUNG = "Termin am Dienstag um 14 Uhr vereinbart.";
const AUFGABE_ZUSAMMENFASSUNG = "Termin am Dienstag in den Kalender eintragen";
const AUFGABE_WEBHOOK = "Rueckruf der Praxis am Montag abwarten";

const AUFGABEN_SPERRE_DES_ANRUFS_SQL = "SELECT pg_advisory_lock(hashtext($1))";
const AUFGABEN_FREIGABE_SQL = "SELECT pg_advisory_unlock(hashtext($1))";
const WARTENDE_SQL = `SELECT count(*)::int AS anzahl FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
const STAND_SQL = `SELECT c.summary,
  (SELECT count(*)::int FROM transcript_segment s WHERE s.call_id = c.id) AS zeilen,
  ARRAY(SELECT a.text FROM action_item a WHERE a.call_id = c.id ORDER BY a.text) AS aufgaben
  FROM call c WHERE c.id = $1`;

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
  return speicher;
}

async function beendeterAnruf(speicher) {
  const anruf = speicher.createCall({ direction: "outbound", from: MANDANT.e164, to: ZIEL, tenantId: MANDANT.id });
  for (const [rolle, text] of GESPRAECH) await speicher.addTranscript(anruf.id, rolle, text);
  await speicher.endCallRecord(anruf.id, "completed");
  await speicher.schreibvorgaengeAbwarten();
  return anruf.id;
}

function verfolge(arbeit) {
  const lauf = { fertig: false, ereignisse: new EventEmitter() };
  lauf.ergebnis = arbeit.then(
    (wert) => ({ wert }),
    (fehler) => ({ fehler }),
  ).finally(() => {
    lauf.fertig = true;
    lauf.ereignisse.emit("aenderung", "fertig");
  });
  return lauf;
}

async function wartendeAufSperre(sql) {
  return (await sql(WARTENDE_SQL)).rows[0].anzahl;
}

test(
  "#8555: legt der Post-Call-Webhook eine Aufgabe an, während die Zusammenfassung desselben Anrufs gespeichert wird, bleiben Zusammenfassung, beide Aufgaben und das gelöschte Transkript erhalten",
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
      const callId = await beendeterAnruf(await oeffneSpeicher(pool));
      const webhook = await oeffneSpeicher(pool);
      const abschluss = await oeffneSpeicher(pool);

      await sql(AUFGABEN_SPERRE_DES_ANRUFS_SQL, [callId]);
      const aufgabe = verfolge(webhook.addActionItem(callId, AUFGABE_WEBHOOK, "todo"));
      await warteBis(t, { quellen: [sperren, aufgabe.ereignisse] }, async () => aufgabe.fertig || (await wartendeAufSperre(sql)) === 1);
      const zusammenfassung = verfolge(abschluss.zusammenfassungAbschliessen(callId, {
        summary: ZUSAMMENFASSUNG,
        objectiveAchieved: true,
        result: null,
        actionItems: [AUFGABE_ZUSAMMENFASSUNG],
      }));
      await warteBis(t, { quellen: [sperren, zusammenfassung.ereignisse] }, async () => zusammenfassung.fertig || (await wartendeAufSperre(sql)) === 2);
      await sql(AUFGABEN_FREIGABE_SQL, [callId]);

      const [ergebnisAufgabe, ergebnisZusammenfassung] = await Promise.all([aufgabe.ergebnis, zusammenfassung.ergebnis]);
      assert.equal(ergebnisZusammenfassung.fehler?.message, undefined, "das Speichern der Zusammenfassung scheitert nicht an der gleichzeitigen Aufgabe");
      assert.equal(ergebnisAufgabe.fehler?.message, undefined, "die Aufgabe des Webhooks scheitert nicht an der gleichzeitigen Zusammenfassung");
      assert.deepEqual(
        (await sql(STAND_SQL, [callId])).rows[0],
        { summary: ZUSAMMENFASSUNG, zeilen: 0, aufgaben: [AUFGABE_WEBHOOK, AUFGABE_ZUSAMMENFASSUNG].sort() },
        "Zusammenfassung und beide Aufgaben sind gespeichert, das Transkript ist gelöscht",
      );
    } finally {
      await verwaltung.end();
      await pool.end();
    }
  },
);

test(
  "Schließen zwei Server dieselbe Zusammenfassung gleichzeitig ab, gilt die erste, und der zweite erhält false und hinterlässt keine Aufgabe",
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
    const abschliessen = (server, callId, { summary, aufgabe }) =>
      verfolge(server.zusammenfassungAbschliessen(callId, { summary, result: null, actionItems: [aufgabe], imPosteingang: false }));
    try {
      const serverA = await oeffneSpeicher(pool);
      await seedeMandant(sql, MANDANT);
      const serverB = await oeffneSpeicher(pool);
      const callId = await beendeterAnruf(serverA);

      await sql(AUFGABEN_SPERRE_DES_ANRUFS_SQL, [callId]);
      const erste = abschliessen(serverA, callId, { summary: ZUSAMMENFASSUNG, aufgabe: AUFGABE_ZUSAMMENFASSUNG });
      await warteBis(t, { quellen: [sperren, erste.ereignisse] }, async () => erste.fertig || (await wartendeAufSperre(sql)) === 1);
      const zweite = abschliessen(serverB, callId, { summary: "Zweite Bewertung.", aufgabe: "Aufgabe der zweiten Bewertung" });
      await warteBis(t, { quellen: [sperren, zweite.ereignisse] }, async () => zweite.fertig || (await wartendeAufSperre(sql)) === 2);
      await sql(AUFGABEN_FREIGABE_SQL, [callId]);

      assert.deepEqual(await Promise.all([erste.ergebnis, zweite.ergebnis]), [{ wert: true }, { wert: false }]);
      assert.deepEqual((await sql(STAND_SQL, [callId])).rows[0], { summary: ZUSAMMENFASSUNG, zeilen: 0, aufgaben: [AUFGABE_ZUSAMMENFASSUNG] });
    } finally {
      await verwaltung.end();
      await pool.end();
    }
  },
);
