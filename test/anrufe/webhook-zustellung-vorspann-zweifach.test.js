import assert from "node:assert/strict";
import { test } from "node:test";

import pg from "pg";

import { PROVIDER_WEBHOOK_HARDCUT_MS } from "../../src/begriffe/turn-budget.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { TELNYX_GAP10_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { nowSeconds } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { makeTelnyxSigner, startServer } from "../helpers.js";
import { starteDatenbankRelais } from "./datenbank-relais.js";
import { postgresAenderungen, postgresVorhanden } from "./hermes-mit-postgres.js";
import { WEBHOOK_ZUSTELLUNG_SECRET, mitDatenbankVorDemStart } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const ANRUF = "call_vorsp1";
const ANRUF_HAENGT = "call_vorsp2";
const ANRUF_ZWEI = "call_vorsp3";
const ZWEI_ANRUFE = 2;
const CALLEE_BEIN = "cc_callee_vorsp";
const EL_BEIN = "cc_el_vorsp";
const EINMAL = 1;
const SEGMENT_SQL =
  "INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1, $2, $3, $4, now()::text)";
const BRUECKE_SQL =
  "UPDATE call SET call_control_id = $2, el_call_control_id = $3, bridged_at = now() WHERE id = $1";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164,
  to_e164, goal, started_at, answered_at, max_duration_s, provider)
  VALUES ($1, $2, $3, 'outbound', 'active', (SELECT e164 FROM number WHERE tenant_id = $2),
  '+4915112345678', 'Testziel', now()::text, now()::text, 600, 'telnyx')`;
const GESPRAECH_SQL = "UPDATE call SET cost_profile = $2, elevenlabs_conversation_id = $3 WHERE id = $1";
const ZEILEN = [
  { role: "caller", text: "Ich moechte einen Termin" },
  { role: "agent", text: "Gern, wann passt es Ihnen?" },
];
const STATUS_SQL = "SELECT status FROM call WHERE id = $1";
const WIEDERHOLT_LOG = /\[webhook-idempotenz\] wiederholte_zustellung weg=vorspann art=antwort_wiederholt/;
const OHNE_ERKENNUNG = "[webhook-idempotenz] wiederholte_zustellung weg=vorspann art=ohne_erkennung grund=frist";

function verwaltungsAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

function signiertesAuflegen(signer, callId) {
  const rumpf = JSON.stringify({
    data: { id: `evt-${callId}`, event_type: "call.hangup", payload: { call_control_id: CALLEE_BEIN } },
  });
  const zeitstempel = String(nowSeconds());
  return {
    pfad: `/voice/vorspann?callId=${callId}`,
    optionen: {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf),
        "telnyx-timestamp": zeitstempel,
      },
      body: rumpf,
    },
  };
}

const senden = async (instanz, zustellung) =>
  (await abrufMitFrist(`${instanz.localUrl}${zustellung.pfad}`, zustellung.optionen)).status;

function starteTelnyxAttrappe(auflegen) {
  return starteAttrappe((anfrage, antwort) => {
    anfrage.resume();
    anfrage.on("end", () => {
      if (anfrage.url.endsWith("/actions/hangup")) auflegen.push(anfrage.url);
      antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
      antwort.end(JSON.stringify({ data: { result: "ok" } }));
    });
  });
}

async function gebrueckterAnruf(sql, callId) {
  for (const { role, text } of ZEILEN) await sql(SEGMENT_SQL, [callId, BOOTSTRAP_TENANT_ID, role, text]);
  await sql(BRUECKE_SQL, [callId, CALLEE_BEIN, EL_BEIN]);
}

async function anrufMitElevenLabs(sql, callId) {
  const { costProfile, elevenlabsConversationId } = verbundenerAnruf(callId);
  await gebrueckterAnruf(sql, callId);
  await sql(GESPRAECH_SQL, [callId, costProfile, elevenlabsConversationId]);
}

const verbundenerAnruf = (id) => mitGespraech({ id, direction: "outbound", transcript: ZEILEN });

async function fertigeGespraecheFuer(t, anrufe) {
  const gespraeche = await starteFertigeGespraeche(anrufe.map(verbundenerAnruf));
  t.after(() => gespraeche.close());
  return gespraeche.env;
}

test("Auflegen des Vorspann-Anrufs gleichzeitig an zwei Instanzen: genau eine Zusammenfassung und ein Auflegen des EL-Beins", { timeout: ZEITGRENZE_MS }, async (t) => {
  const auflegen = [];
  const telnyx = await starteTelnyxAttrappe(auflegen);
  t.after(() => telnyx.close());
  const env = {
    ...(await fertigeGespraecheFuer(t, [ANRUF])),
    TELNYX_API_BASE: telnyx.url,
    TELNYX_API_KEY: TELNYX_GAP10_SCHLUESSEL,
    WEBHOOK_ZUSTELLUNG_SECRET,
  };
  await mitDatenbankVorDemStart(t, { anrufe: [ANRUF], env, aenderungen: true }, async ({ sql, signer, modell, starte, aenderungen }) => {
    await anrufMitElevenLabs(sql, ANRUF);
    const [a, b] = [await starte(), await starte()];
    const vorher = modell.count();
    const zustellung = signiertesAuflegen(signer, ANRUF);
    const [vonA, vonB] = await Promise.all([senden(a, zustellung), senden(b, zustellung)]);
    assert.equal(vonA, HTTP_OK);
    assert.equal(vonB, HTTP_OK);
    const quellen = { quellen: [aenderungen, telnyx.ereignisse, a.ereignisse, b.ereignisse] };
    await warteBis(t, quellen, () => modell.count() - vorher >= EINMAL);
    await warteBis(t, quellen, () => WIEDERHOLT_LOG.test(a.stdout + b.stdout) && auflegen.some((pfad) => pfad.includes(EL_BEIN)));
    assert.equal(modell.count() - vorher, EINMAL);
    assert.equal(auflegen.filter((pfad) => pfad.includes(EL_BEIN)).length, EINMAL);
    assert.match(a.stdout + b.stdout, WIEDERHOLT_LOG);
  });
});

async function mitHaengenderAblage(t, lauf) {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const db = await echteDatenbankMitRolle(t);
  const relais = await starteDatenbankRelais(db.adresse);
  const verwaltung = new pg.Client({ connectionString: verwaltungsAdresse(db.adresse) });
  await verwaltung.connect();
  const signer = makeTelnyxSigner();
  const umgebung = pgStartUmgebung(relais.adresse, {
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    WEBHOOK_ZUSTELLUNG_SECRET,
  });
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  let instanz = null;
  let aenderungen;
  try {
    await (await startServer({ env: umgebung })).stop();
    await sql(ANRUF_SQL, [ANRUF_HAENGT, BOOTSTRAP_TENANT_ID, `tok_${ANRUF_HAENGT}`]);
    await gebrueckterAnruf(sql, ANRUF_HAENGT);
    aenderungen = await postgresAenderungen(t, db.adresse);
    instanz = await startServer({ env: umgebung });
    return await lauf({ a: instanz, sql, signer, relais, aenderungen });
  } finally {
    relais.fortsetzen();
    await instanz?.stop();
    await relais.schliessen();
    await aenderungen?.schliessen();
    await verwaltung.end();
  }
}

test("Auflegen bei hängender Datenbank: die Instanz antwortet rechtzeitig mit 503, und die nächste Zustellung beendet den Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHaengenderAblage(t, async ({ a, sql, signer, relais, aenderungen }) => {
    relais.anhalten();
    const beginn = Date.now();
    const status = await senden(a, signiertesAuflegen(signer, ANRUF_HAENGT));
    assert.equal(status, HTTP_NICHT_ERREICHBAR);
    assert.ok(Date.now() - beginn < PROVIDER_WEBHOOK_HARDCUT_MS);
    assert.ok(a.stdout.includes(OHNE_ERKENNUNG), a.stdout);
    relais.fortsetzen();
    assert.equal(await senden(a, signiertesAuflegen(signer, ANRUF_HAENGT)), HTTP_OK);
    const stand = await warteBis(t, { quellen: [aenderungen] }, async () => {
      const { status: zustand } = (await sql(STATUS_SQL, [ANRUF_HAENGT])).rows[0];
      return zustand === "completed" && zustand;
    });
    assert.equal(stand, "completed");
  });
});

test("Gleicher Körper zur selben Zeit für zwei verschiedene Anrufe: beide werden verarbeitet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telnyx = await starteTelnyxAttrappe([]);
  t.after(() => telnyx.close());
  const env = { ...(await fertigeGespraecheFuer(t, [ANRUF, ANRUF_ZWEI])), TELNYX_API_BASE: telnyx.url, TELNYX_API_KEY: TELNYX_GAP10_SCHLUESSEL, WEBHOOK_ZUSTELLUNG_SECRET };
  await mitDatenbankVorDemStart(t, { anrufe: [ANRUF, ANRUF_ZWEI], env, aenderungen: true }, async ({ sql, signer, modell, starte, aenderungen }) => {
    await anrufMitElevenLabs(sql, ANRUF);
    await anrufMitElevenLabs(sql, ANRUF_ZWEI);
    const a = await starte();
    const vorher = modell.count();
    const erste = signiertesAuflegen(signer, ANRUF);
    const zweite = { ...erste, pfad: `/voice/vorspann?callId=${ANRUF_ZWEI}` };
    assert.equal(await senden(a, erste), HTTP_OK);
    assert.equal(await senden(a, zweite), HTTP_OK);
    await warteBis(t, { quellen: [aenderungen, telnyx.ereignisse, a.ereignisse] }, () => modell.count() - vorher >= ZWEI_ANRUFE);
    assert.equal(modell.count() - vorher, ZWEI_ANRUFE);
  });
});
