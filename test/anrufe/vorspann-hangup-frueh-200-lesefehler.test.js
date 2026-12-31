import assert from "node:assert/strict";
import test from "node:test";

import pg from "pg";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { starteAnAnbieter, postgresAenderungen, postgresVorhanden } from "./hermes-mit-postgres.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";
import { starteAnrufstartAttrappe } from "./elevenlabs-anrufstart-attrappe.js";
import { uhrDesKindes } from "../gemeinsam/kind-fragen.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { uhrAnhalten } from "../helpers/test-uhr.js";
import { bisWartende } from "./vorspann-zwei-instanzen-hilfen.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const ZEITGRENZE_MS = 120_000;
const ZUGRIFFSFRIST_MS = 10_000;
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const LAENGER_ALS_EINE_HALBE_SEKUNDE_MS = 1_500;
const AUDIO = Buffer.alloc(200_000, 0xab);
const CALLEE_BEIN = "cc_callee_frueh200";
const EL_BEIN = "cc_el_frueh200";
const ZIEL = "+4915112399014";
const GEBUCHT_SQL = "SELECT status, failure_reason AS grund, billed_at AS gebucht FROM call WHERE id = $1";
const REGISTRIERUNG = "phnum_pg_seed";

const beinFuer = (roh) => (roh.includes('-el"') ? EL_BEIN : CALLEE_BEIN);

function starteAnbieter() {
  const aufrufe = { auflegen: [] };
  const anfrageVon = (anfrage) =>
    new Promise((fertig) => {
      const teile = [];
      anfrage.on("data", (stueck) => teile.push(stueck));
      anfrage.on("end", () => fertig(Buffer.concat(teile).toString()));
    });
  const server = starteAttrappe(async (anfrage, antwort) => {
    const roh = await anfrageVon(anfrage);
    if (anfrage.url.startsWith("/v1/text-to-speech/")) {
      antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
      return antwort.end(AUDIO);
    }
    if (anfrage.url.endsWith("/actions/hangup")) aufrufe.auflegen.push(anfrage.url);
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify({ data: { sid: "v3:frueh200", result: "ok", call_control_id: beinFuer(roh) } }));
  });
  return server.then((attrappe) => ({ attrappe, aufrufe }));
}

function ereignis(signer, srv, { callId, art: eventType }) {
  const rumpf = JSON.stringify({
    data: { id: `evt-${eventType}-${callId}`, event_type: eventType, payload: { call_control_id: CALLEE_BEIN, status: "ok" } },
  });
  const zeitstempel = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf), "telnyx-timestamp": zeitstempel },
    body: rumpf,
  });
}

const platziere = (srv) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: ZIEL, objective: "Termin am Donnerstag vereinbaren", opening_sentence: satzAusAuftrag("Termin am Donnerstag vereinbaren") }),
  });

async function mitAnbieter(t, lauf) {
  const signer = makeTelnyxSigner();
  const { attrappe, aufrufe } = await starteAnbieter();
  t.after(() => attrappe.close());
  const env = {
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    WEBHOOK_ZUSTELLUNG_SECRET,
    WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS: String(ZUGRIFFSFRIST_MS),
    ELEVENLABS_API_BASE: attrappe.url,
    TELNYX_API_BASE: attrappe.url,
  };
  const db = await echteDatenbankMitRolle(t);
  const adresse = new URL(process.env[POSTGRES_VARIABLE]);
  adresse.pathname = new URL(db.adresse).pathname;
  const verwaltung = new pg.Client({ connectionString: adresse.href });
  await verwaltung.connect();
  const anbieter = await starteAnrufstartAttrappe({ t });
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  const starte = () => starteAnAnbieter({ ...db, t }, anbieter, env);
  let a = await starte();
  let aenderungen;
  try {
    await a.stop();
    await sql("UPDATE tenant SET owner_name = $2, first_name = $3 WHERE id = $1", [
      BOOTSTRAP_TENANT_ID,
      `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`,
      OWNER_TEST_FIRST_NAME,
    ]);
    await sql("UPDATE number SET provider_agent_phone_number_id = $2 WHERE tenant_id = $1", [BOOTSTRAP_TENANT_ID, REGISTRIERUNG]);
    aenderungen = await postgresAenderungen(t, db.adresse);
    const sperren = await sperrAenderungen(t, db.adresse);
    a = await starte();
    const neustart = async () => {
      await a.stop();
      a = await starte();
      return a;
    };
    await lauf({ a, neustart, sperren, sql, signer, aufrufe, aenderungen });
  } finally {
    await a.stop();
    await anbieter.schliessen();
    await aenderungen?.schliessen();
    await verwaltung.end();
  }
}

const callIdVon = async (sql) => {
  const { rows } = await sql("SELECT id FROM call WHERE to_e164 = $1", [ZIEL]);
  assert.equal(rows.length, 1);
  return rows[0].id;
};

async function auflegenMitLangsamemLesefehler({ t, srv, sperren, sql, signer, callId, tabelle }) {
  await sql("BEGIN");
  await sql(`LOCK TABLE ${tabelle} IN ACCESS EXCLUSIVE MODE`);
  const antwort = ereignis(signer, srv, { callId, art: "call.hangup" });
  await bisWartende(t, { sperren }, 1);
  await uhrDesKindes(srv.child, { auchMittenImZugriff: true }).vorstellen(LAENGER_ALS_EINE_HALBE_SEKUNDE_MS);
  await sql(`ALTER TABLE ${tabelle} RENAME TO ${tabelle}_weg`);
  await sql("COMMIT");
  const { status } = await antwort;
  await sql(`ALTER TABLE ${tabelle}_weg RENAME TO ${tabelle}`);
  return status;
}

for (const { fall, tabelle } of [
  { fall: "der Anruf", tabelle: "call" },
  { fall: "der Vorspann-Zustand", tabelle: "vorspann_zustand" },
])
  test(`Dauert das Lesen beim Auflegen länger als eine halbe Sekunde und ist ${fall} dann nicht lesbar, bekommt Telnyx 503, und die nächste Zustellung beendet den Anruf`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (!postgresVorhanden()) return;
    await mitAnbieter(t, async ({ a, neustart, sperren, sql, signer, aufrufe, aenderungen }) => {
      assert.equal((await platziere(a)).status, HTTP_OK);
      const callId = await callIdVon(sql);
      const frisch = await neustart();
      await frisch.hintergrund.anhalten();
      await uhrAnhalten(frisch);
      await frisch.hintergrund.abwarten();
      assert.equal(await auflegenMitLangsamemLesefehler({ t, srv: frisch, sperren, sql, signer, callId, tabelle }), HTTP_NICHT_ERREICHBAR);
      assert.equal((await sql(GEBUCHT_SQL, [callId])).rows[0].status, "active");
      assert.deepEqual(aufrufe.auflegen, []);

      assert.equal((await ereignis(signer, frisch, { callId, art: "call.hangup" })).status, HTTP_OK);
      const { status, grund } = (await sql(GEBUCHT_SQL, [callId])).rows[0];
      assert.deepEqual({ status, grund }, { status: "failed", grund: "no-answer" });
      await warteBis(t, { quellen: [aenderungen] }, async () => (await sql(GEBUCHT_SQL, [callId])).rows[0].gebucht);
    });
  });
