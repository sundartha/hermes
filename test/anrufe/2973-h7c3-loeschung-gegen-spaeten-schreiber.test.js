import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore, warteBis } from "../pg-helpers.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { starteAttrappe } from "./attrappen-server.js";
import { ersterAbrufNachAuflegen } from "./erster-abruf-nach-auflegen.js";
import {
  anrufAnBis,
  mandantenAbruf,
  postgresAenderungen,
  postgresVorhanden,
  seedeMandant,
  starteAnAnbieter,
  starteAttrappeMitGespraechsende,
  transkriptSql,
} from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const HTTP_ABGEWIESEN = 401;
const ZUSAMMENFASSUNG_GESCHEITERT = /\[summary\]/;
const ZIEL = "+4915112340941";
const ZIEL_B = "+4915112340942";
const MANDANT_A = Object.freeze({ id: "tenant_h7c3_sa", sub: "sub-h7c3-sa", e164: "+4930555000341", privateNumber: ZIEL });
const MANDANT_B = Object.freeze({ id: "tenant_h7c3_sb", sub: "sub-h7c3-sb", e164: "+4930555000342" });
const GESPRAECH = Object.freeze([
  { role: "agent", message: "Guten Tag, hier ist die KI-Assistentin von Mandant Test." },
  { role: "user", message: "Ja, bitte sehr, worum geht es?" },
  { role: "agent", message: "Ich moechte einen Termin am Donnerstag vereinbaren." },
  { role: "user", message: "Donnerstag um zehn Uhr passt." },
]);
const VORSPANN_ZEILEN = 1;
const ZEILEN_SQL = `SELECT
  (SELECT count(*)::int FROM call WHERE id = $1) AS anrufe,
  (SELECT count(*)::int FROM transcript_segment WHERE call_id = $1) AS zeilen`;

const gestartet = (anruf) => Boolean(anruf.konversation);
const beendet = (anruf) => anruf.status !== "active";
const inDatenbank = async (sql, id) => (await sql(ZEILEN_SQL, [id])).rows[0];

async function zustandVon(prozess, mandant) {
  const antwort = await mandantenAbruf(prozess, mandant.sub).hole("/api/state");
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function starteSprachmodellMitSperre() {
  let durchlass = Promise.resolve();
  let meldeAnfrage = () => {};
  const attrappe = await starteAttrappe(async (anfrage, antwort) => {
    anfrage.resume();
    meldeAnfrage();
    await durchlass;
    antwort.writeHead(HTTP_ABGEWIESEN, { "content-type": "application/json" });
    antwort.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "abgewiesen" } }));
  });
  return {
    ...attrappe,
    halte() {
      const sperre = {};
      durchlass = new Promise((loese) => {
        sperre.loese = loese;
      });
      sperre.angefragt = new Promise((angekommen) => {
        meldeAnfrage = angekommen;
      });
      return sperre;
    },
  };
}

async function loescheUeberDrittenSpeicher(db, mandantId) {
  const pool = new pg.Pool({ connectionString: db.adresse });
  pool.on("error", () => {});
  const runner = {
    withClient: async (arbeit) => {
      const client = await pool.connect();
      try {
        return await arbeit({ query: (text, params) => client.query(text, params), exec: (text) => client.query(text) });
      } finally {
        client.release();
      }
    },
  };
  try {
    const store = makePgStore(runner);
    await store.init();
    return await store.eraseTenantData(mandantId);
  } finally {
    await pool.end();
  }
}

test(
  "H7C3-SPAETER-SCHREIBER: schreibt Prozess A nach der Loeschung der Mandantendaten durch einen anderen Prozess weiter, kehrt der Anruf samt Zeilen nicht in die Datenbank zurueck",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return t.skip("kein Postgres");
    const db = await echteDatenbankMitRolle(t);
    const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
    await verwaltung.connect();
    const anbieter = await starteAttrappeMitGespraechsende({ t });
    const sprachmodell = await starteSprachmodellMitSperre();
    const env = {
      ELEVENLABS_INBOUND_TENANT_IDS: [BOOTSTRAP_TENANT_ID, MANDANT_A.id, MANDANT_B.id].join(","),
      ELEVENLABS_RESULT_POLL_MS: "200",
      FRISTEN_TAKT_MS: "40",
      ANTHROPIC_BASE_URL: sprachmodell.url,
    };
    const prozesse = [];
    const starte = async () => {
      const prozess = await starteAnAnbieter({ ...db, t }, anbieter, env);
      prozesse.push(prozess);
      return prozess;
    };
    const sql = (text, parameter) => verwaltung.query(text, parameter);
    try {
      await (await starte()).stop();
      for (const mandant of [MANDANT_A, MANDANT_B]) await seedeMandant(sql, mandant);
      const aenderungen = await postgresAenderungen(t, db.adresse);
      const a = await starte();
      const b = await starte();
      assert.equal((await mandantenAbruf(a, MANDANT_A.sub).rufeAn(ZIEL)).status, HTTP_OK);
      const angelegt = await anrufAnBis(sql, { ziel: ZIEL, genug: gestartet, t, aenderungen });
      await transkriptSql(sql, angelegt, { anzahl: VORSPANN_ZEILEN, t, aenderungen });
      const sperre = sprachmodell.halte();
      anbieter.beendeGespraech(angelegt.konversation, GESPRAECH);
      await ersterAbrufNachAuflegen(t, { instanzen: [a], sql, aenderungen, callId: angelegt.id });
      await sperre.angefragt;
      const fertig = await anrufAnBis(sql, { ziel: ZIEL, genug: beendet, t, aenderungen });
      await transkriptSql(sql, fertig, { anzahl: GESPRAECH.length + VORSPANN_ZEILEN, t, aenderungen });

      const entfernt = await loescheUeberDrittenSpeicher(db, MANDANT_A.id);
      assert.equal(entfernt.calls, 1);
      sperre.loese();
      await warteBis(t, { quellen: [a.ereignisse], kind: a.child, ausgabe: () => a.stdout }, () =>
        ZUSAMMENFASSUNG_GESCHEITERT.test(a.stdout),
      );

      assert.equal((await mandantenAbruf(a, MANDANT_B.sub).rufeAn(ZIEL_B)).status, HTTP_OK);
      await anrufAnBis(sql, { ziel: ZIEL_B, genug: gestartet, t, aenderungen });

      assert.deepEqual(await inDatenbank(sql, fertig.id), { anrufe: 0, zeilen: 0 });
      for (const prozess of [a, b]) {
        const zustand = await zustandVon(prozess, MANDANT_A);
        assert.equal(zustand.calls.find((anruf) => anruf.id === fertig.id), undefined);
      }
    } finally {
      await Promise.all(prozesse.map((prozess) => prozess.stop()));
      await anbieter.schliessen();
      await sprachmodell.close();
      await verwaltung.end();
    }
  },
);

async function neuerAnruf() {
  const { store, db } = await makePgTestStore();
  const anruf = store.createCall({ direction: "outbound", from: MANDANT_A.e164, to: ZIEL, tenantId: BOOTSTRAP_TENANT_ID });
  const zeilen = async () => (await db.query(`SELECT status, summary FROM call WHERE id = $1`, [anruf.id])).rows;
  return { store, db, anruf, id: anruf.id, zeilen };
}

async function gespeicherterAnruf() {
  const neu = await neuerAnruf();
  await neu.store.persistCall(neu.id);
  return neu;
}

test("H7C3-BEENDET-NEU: ein Anruf, der beendet wird, bevor sein Anlegen bestaetigt ist, wird in die Datenbank geschrieben", async () => {
  const { store, id, zeilen } = await neuerAnruf();
  await store.endCallRecord(id, "completed");
  assert.deepEqual(await zeilen(), [{ status: "completed", summary: null }]);
});

test("H7C3-BEENDET-VORHANDEN: eine Aenderung an einem beendeten Anruf, dessen Zeile noch in der Datenbank steht, wird gespeichert", async () => {
  const { store, id, zeilen } = await gespeicherterAnruf();
  await store.endCallRecord(id, "completed");
  await store.recordProviderCallResult(id, { summary: "Nachgetragen" });
  assert.deepEqual(await zeilen(), [{ status: "completed", summary: "Nachgetragen" }]);
});

test("H7C3-LAUFEND: fehlt die Zeile eines laufenden, schon geschriebenen Anrufs in der Datenbank, legt der naechste Schreibvorgang sie nicht wieder an", async () => {
  const { store, db, id, zeilen } = await gespeicherterAnruf();
  await db.query(`DELETE FROM call WHERE id = $1`, [id]);
  await store.recordCallControlId(id, "cc_spaeter");
  assert.deepEqual(await zeilen(), []);
});

test("H7C3-VERWORFEN: fehlt die Zeile eines beendeten Anrufs, legt kein spaeterer Schreibvorgang ihn samt Aktionspunkt wieder an, die Instanz haelt ihn nicht mehr, und die uebrigen Anrufe bleiben gespeichert", async () => {
  const { store, db, id } = await gespeicherterAnruf();
  const anderer = store.createCall({ direction: "outbound", from: MANDANT_B.e164, to: ZIEL_B, tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(anderer.id);
  await db.query(`DELETE FROM call WHERE id = $1`, [id]);
  await store.endCallRecord(id, "completed");
  assert.equal(await store.addActionItem(id, "Rueckruf", "todo"), null);
  await store.recordProviderCallResult(anderer.id, { summary: "Bleibt" });
  assert.deepEqual((await db.query(`SELECT id, summary FROM call`)).rows, [{ id: anderer.id, summary: "Bleibt" }]);
  assert.deepEqual((await db.query(`SELECT id FROM action_item`)).rows, []);
  assert.equal(await store.leseCall(id), null);
  assert.equal(store.anrufHierBewacht(id), false);
});
