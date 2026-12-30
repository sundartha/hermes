import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { postgresAenderungen, starteHermesAufEchtemPostgres } from "./hermes-mit-postgres.js";
import { calleeVon, elVon, hebeAb, legeAnruf, makeTelnyxSigner, neueAnrufNummer, setzeVorAuflegenHaken, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const ANRUF_NUMMER = 0;
const ZWEI_BEINE = 2;
const EIGENER_NAME = "Jonas Beispiel";
const EIGENER_VORNAME = "Jonas";
const KENNUNG = "3553pg";
const PUBLIC_URL = "https://agent.test";
const REGISTRIERUNG = "phnum_pg_3553";
const EL_SPALTE_SQL = "SELECT el_call_control_id FROM call WHERE id = $1";

const ABGEHOBEN_SQL = "SELECT id FROM call WHERE answered_at IS NOT NULL";
const SCHREIBENDE_SITZUNGEN_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_xid IS NOT NULL`;
const RUHE = 0;

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function mitHermesAufPostgres(t, lauf) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  const gestartet = [];
  const quellen = { aenderungen: null, sperren: null };
  const bis = (bedingung) =>
    warteBis(t, { quellen: [quellen.aenderungen, quellen.sperren, ...gestartet.map((instanz) => instanz.ereignisse)] }, async () => {
      await quellen.sperren.lesen();
      return bedingung();
    });
  const nachAbgehobenGespeichert = async () => {
    await bis(async () => (await sql(ABGEHOBEN_SQL)).rows.length > 0);
    await bis(async () => (await sql(SCHREIBENDE_SITZUNGEN_SQL)).rows[0].anzahl === RUHE);
  };
  const attrappe = await starteAttrappe(nachAbgehobenGespeichert);
  const signer = makeTelnyxSigner();
  const zusatz = vorspannUmgebung({ attrappe, signer, publicUrl: PUBLIC_URL, kennung: KENNUNG });
  const starte = async () => {
    const instanz = await starteHermesAufEchtemPostgres(db.adresse, zusatz);
    gestartet.push(instanz);
    return instanz;
  };
  try {
    await (await starte()).stop();
    await verwaltung.query("UPDATE tenant SET owner_name = $2, first_name = $3 WHERE id = $1", [BOOTSTRAP_TENANT_ID, EIGENER_NAME, EIGENER_VORNAME]);
    await verwaltung.query("UPDATE number SET provider_agent_phone_number_id = $2 WHERE tenant_id = $1", [BOOTSTRAP_TENANT_ID, REGISTRIERUNG]);
    quellen.aenderungen = await postgresAenderungen(t, db.adresse);
    quellen.sperren = await sperrAenderungen(t, db.adresse);
    await lauf({ starte, attrappe, signer, sql, bis });
  } finally {
    await Promise.all(gestartet.map((instanz) => instanz.stop().catch(() => {})));
    await attrappe.close();
    await verwaltung.end();
  }
}

test("3553-K2: auf Postgres kennt Hermes nach dem Abheben und einem Neustart das EL-Bein und legt beim Abbrechen beide Beine auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const auflegen = new EventEmitter();
  setzeVorAuflegenHaken(async () => auflegen.emit("aenderung", "auflegen"));
  t.after(() => setzeVorAuflegenHaken(async () => {}));
  await mitHermesAufPostgres(t, async ({ starte, attrappe, signer, sql, bis }) => {
    const erste = await starte();
    const callId = await legeAnruf(erste, neueAnrufNummer(ANRUF_NUMMER));
    assert.ok(callId);
    assert.equal((await hebeAb(erste, signer, callId)).status, HTTP_OK);
    await bis(async () => (await sql(EL_SPALTE_SQL, [callId])).rows[0]?.el_call_control_id === elVon(callId));
    await erste.stop();
    const zweite = await starte();
    const vorher = attrappe.pfade.length;
    const beendet = await abrufMitFrist(`${zweite.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
    assert.equal(beendet.status, HTTP_OK);
    const neuePfade = () => attrappe.pfade.slice(vorher);
    const aufgelegt = () => neuePfade().filter((pfad) => pfad.endsWith("/actions/hangup")).sort();
    await warteBis(t, { quellen: [auflegen] }, () => aufgelegt().length >= ZWEI_BEINE);
    assert.deepEqual(aufgelegt(), [`/v2/calls/${calleeVon(callId)}/actions/hangup`, `/v2/calls/${elVon(callId)}/actions/hangup`]);
  });
});
