import assert from "node:assert/strict";
import test from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const AUDIO = Buffer.alloc(200_000, 0xab);
const CALLEE_BEIN = "cc_callee_lesefehler";
const EL_BEIN = "cc_el_lesefehler";
const ZIEL = "+4915112399004";
const ZUSTAND_FEHLT = "rueckfall grund=zustand_fehlt";
const STATUS_SQL = "SELECT status, failure_reason FROM call WHERE id = $1";
const GEBUCHT_SQL = "SELECT status, billed_at AS gebucht FROM call WHERE id = $1";
const ANGENOMMEN_SQL = "SELECT el_call_control_id FROM call WHERE id = $1";
const TABELLE_WEG = "ALTER TABLE vorspann_zustand RENAME TO vorspann_zustand_weg";
const TABELLE_DA = "ALTER TABLE vorspann_zustand_weg RENAME TO vorspann_zustand";

const beinFuer = (roh) => (roh.includes('-el"') ? EL_BEIN : CALLEE_BEIN);

function starteAnbieter() {
  const aufrufe = { wiedergaben: [], auflegen: [] };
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
    if (anfrage.url.endsWith("/actions/playback_start")) aufrufe.wiedergaben.push(JSON.parse(roh));
    if (anfrage.url.endsWith("/actions/hangup")) aufrufe.auflegen.push(anfrage.url);
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify({ data: { sid: "v3:lesefehler", result: "ok", call_control_id: beinFuer(roh) } }));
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
    body: JSON.stringify({ to: ZIEL, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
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
    ELEVENLABS_API_BASE: attrappe.url,
    TELNYX_API_BASE: attrappe.url,
  };
  await mitZweiHermesAufPostgres(t, { env, aenderungen: true }, (instanzen) =>
    lauf({ ...instanzen, signer, aufrufe, quellen: [instanzen.aenderungen, attrappe.ereignisse] }),
  );
}

const callIdVon = async (sql) => {
  const { rows } = await sql("SELECT id FROM call WHERE to_e164 = $1", [ZIEL]);
  assert.equal(rows.length, 1);
  return rows[0].id;
};

const zaehleMarke = (instanzen, marke) => instanzen.reduce((summe, srv) => summe + srv.stdout.split(marke).length - 1, 0);

test("Ist die Zeile beim Auflegen nicht lesbar, antwortet die Route mit 503 und der Anruf bleibt aktiv", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async ({ a, b, sql, signer, aufrufe }) => {
    assert.equal((await platziere(a)).status, HTTP_OK);
    const callId = await callIdVon(sql);
    await sql(TABELLE_WEG);
    assert.equal((await ereignis(signer, b, { callId, art: "call.hangup" })).status, HTTP_NICHT_ERREICHBAR);
    assert.deepEqual((await sql(STATUS_SQL, [callId])).rows, [{ status: "active", failure_reason: null }]);
    assert.equal(zaehleMarke([a, b], ZUSTAND_FEHLT), 0);
    assert.deepEqual(aufrufe.wiedergaben, []);
  });
});

test("Wird das Auflegen nach der Wiederherstellung erneut zugestellt, ist der Anruf beendet", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async ({ a, b, sql, signer, quellen }) => {
    assert.equal((await platziere(a)).status, HTTP_OK);
    const callId = await callIdVon(sql);
    await sql(TABELLE_WEG);
    assert.equal((await ereignis(signer, b, { callId, art: "call.hangup" })).status, HTTP_NICHT_ERREICHBAR);
    await sql(TABELLE_DA);
    assert.equal((await ereignis(signer, b, { callId, art: "call.hangup" })).status, HTTP_OK);
    await warteBis(t, { quellen }, async () => {
      const [zeile] = (await sql(GEBUCHT_SQL, [callId])).rows;
      return zeile.status !== "active" && zeile.gebucht;
    });
    const gebucht = (await sql(GEBUCHT_SQL, [callId])).rows[0];
    assert.equal(gebucht.status, "failed");
    assert.equal((await ereignis(signer, a, { callId, art: "call.hangup" })).status, HTTP_OK);
    assert.deepEqual((await sql(GEBUCHT_SQL, [callId])).rows[0], gebucht);
    assert.equal(zaehleMarke([a, b], ZUSTAND_FEHLT), 0);
  });
});

test("Wird das Auflegen nach der Wiederherstellung erneut zugestellt, legt Hermes das Gegenbein auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async ({ a, b, sql, signer, aufrufe, quellen }) => {
    assert.equal((await platziere(a)).status, HTTP_OK);
    const callId = await callIdVon(sql);
    assert.equal((await ereignis(signer, a, { callId, art: "call.answered" })).status, HTTP_OK);
    await warteBis(t, { quellen }, () => aufrufe.wiedergaben.length === 1);
    await sql(TABELLE_WEG);
    assert.equal((await ereignis(signer, b, { callId, art: "call.hangup" })).status, HTTP_NICHT_ERREICHBAR);
    assert.deepEqual(aufrufe.auflegen, []);
    await sql(TABELLE_DA);
    assert.equal((await ereignis(signer, b, { callId, art: "call.hangup" })).status, HTTP_OK);
    assert.deepEqual(await warteBis(t, { quellen }, () => aufrufe.auflegen.length === 1 && aufrufe.auflegen), [`/v2/calls/${EL_BEIN}/actions/hangup`]);
  });
});

test("Ist die Zeile beim Abheben nicht lesbar, antwortet die Route mit 503 und nichts wird aufgelegt; die erneute Zustellung startet genau eine Ansage", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async ({ a, sql, signer, aufrufe, quellen }) => {
    assert.equal((await platziere(a)).status, HTTP_OK);
    const callId = await callIdVon(sql);
    await sql(TABELLE_WEG);
    assert.equal((await ereignis(signer, a, { callId, art: "call.answered" })).status, HTTP_NICHT_ERREICHBAR);
    assert.deepEqual((await sql(STATUS_SQL, [callId])).rows, [{ status: "active", failure_reason: null }]);
    assert.deepEqual(aufrufe.auflegen, []);
    assert.deepEqual(aufrufe.wiedergaben, []);
    await sql(TABELLE_DA);
    assert.equal((await ereignis(signer, a, { callId, art: "call.answered" })).status, HTTP_OK);
    await warteBis(t, { quellen }, async () => aufrufe.wiedergaben.length > 0 && (await sql(ANGENOMMEN_SQL, [callId])).rows[0].el_call_control_id === EL_BEIN);
    assert.equal(aufrufe.wiedergaben.length, 1);
    assert.deepEqual(aufrufe.auflegen, []);
  });
});
