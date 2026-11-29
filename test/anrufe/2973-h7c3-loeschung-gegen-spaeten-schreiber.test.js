import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

import { BOOTSTRAP_TENANT_ID, makePgStore } from "../pg-helpers.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import {
  anrufAnBis,
  mandantenAbruf,
  postgresVorhanden,
  seedeMandant,
  starteAnAnbieter,
  starteAttrappeMitGespraechsende,
  transkriptSql,
} from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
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
    const entfernt = await store.eraseTenantData(mandantId);
    await store.drainFlushes();
    return entfernt;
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
    const anbieter = await starteAttrappeMitGespraechsende();
    const env = {
      ELEVENLABS_INBOUND_TENANT_IDS: [BOOTSTRAP_TENANT_ID, MANDANT_A.id, MANDANT_B.id].join(","),
      ELEVENLABS_RESULT_POLL_MS: "200",
    };
    const prozesse = [];
    const starte = async () => {
      const prozess = await starteAnAnbieter(db, anbieter, env);
      prozesse.push(prozess);
      return prozess;
    };
    const sql = (text, parameter) => verwaltung.query(text, parameter);
    try {
      await (await starte()).stop();
      for (const mandant of [MANDANT_A, MANDANT_B]) await seedeMandant(sql, mandant);
      const a = await starte();
      const b = await starte();
      assert.equal((await mandantenAbruf(a, MANDANT_A.sub).rufeAn(ZIEL)).status, HTTP_OK);
      const angelegt = await anrufAnBis(sql, { ziel: ZIEL, genug: gestartet });
      await transkriptSql(sql, angelegt, VORSPANN_ZEILEN);
      anbieter.beendeGespraech(angelegt.konversation, GESPRAECH);
      const fertig = await anrufAnBis(sql, { ziel: ZIEL, genug: beendet });
      await transkriptSql(sql, fertig, GESPRAECH.length + VORSPANN_ZEILEN);

      const entfernt = await loescheUeberDrittenSpeicher(db, MANDANT_A.id);
      assert.equal(entfernt.calls, 1);

      assert.equal((await mandantenAbruf(a, MANDANT_B.sub).rufeAn(ZIEL_B)).status, HTTP_OK);
      await anrufAnBis(sql, { ziel: ZIEL_B, genug: gestartet });

      assert.deepEqual(await inDatenbank(sql, fertig.id), { anrufe: 0, zeilen: 0 });
      for (const prozess of [a, b]) {
        const zustand = await zustandVon(prozess, MANDANT_A);
        assert.equal(zustand.calls.find((anruf) => anruf.id === fertig.id), undefined);
      }
    } finally {
      await Promise.all(prozesse.map((prozess) => prozess.stop()));
      await anbieter.schliessen();
      await verwaltung.end();
    }
  },
);
