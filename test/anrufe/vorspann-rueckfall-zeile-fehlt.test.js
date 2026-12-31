import assert from "node:assert/strict";
import test from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_SERVERFEHLER = 500;
const HTTP_NICHT_ERREICHBAR = 503;
const AUDIO = Buffer.alloc(200_000, 0xab);
const CALLEE_BEIN = "cc_callee_andere";
const EL_BEIN = "cc_el_andere";
const ZIEL = "+4915112399003";
const ZUSTAND_FEHLT = "rueckfall grund=zustand_fehlt";
const STATUS_SQL = "SELECT status, failure_reason FROM call WHERE id = $1";

const beinFuer = (roh) => (roh.includes('-el"') ? EL_BEIN : CALLEE_BEIN);

function starteAnbieter(verhalten) {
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
    if (anfrage.url.endsWith("/actions/hangup") && verhalten.auflegenScheitert) {
      antwort.writeHead(HTTP_SERVERFEHLER, { "content-type": "application/json" });
      return antwort.end("{}");
    }
    if (anfrage.url === "/v2/calls") await verhalten.beiWahl?.();
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify({ data: { sid: "v3:andere", result: "ok", call_control_id: beinFuer(roh) } }));
  });
  return server.then((attrappe) => ({ attrappe, aufrufe }));
}

function ereignis(signer, srv, { callId, art: eventType, kennung = "" }) {
  const rumpf = JSON.stringify({
    data: { id: `evt-${eventType}-${callId}-${kennung}`, event_type: eventType, payload: { call_control_id: CALLEE_BEIN, status: "ok" } },
  });
  const zeitstempel = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf), "telnyx-timestamp": zeitstempel },
    body: rumpf,
  });
}

const platziere = (srv, ziel = ZIEL) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: ziel, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
  });

async function mitAnbieter(t, verhalten, lauf) {
  const signer = makeTelnyxSigner();
  const { attrappe, aufrufe } = await starteAnbieter(verhalten);
  t.after(() => attrappe.close());
  const env = {
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    ELEVENLABS_API_BASE: attrappe.url,
    TELNYX_API_BASE: attrappe.url,
    ...verhalten.umgebung,
  };
  await mitZweiHermesAufPostgres(t, { env, aenderungen: true }, (instanzen) => {
    const quellen = [instanzen.aenderungen, attrappe.ereignisse, instanzen.a.ereignisse, instanzen.b.ereignisse];
    const sobald = (bedingung) => warteBis(t, { quellen }, bedingung);
    return lauf({ ...instanzen, signer, aufrufe, sobald });
  });
}

const callIdVon = async (sql) => {
  const { rows } = await sql("SELECT id FROM call WHERE to_e164 = $1", [ZIEL]);
  assert.equal(rows.length, 1);
  return rows[0].id;
};

const zaehleMarke = (instanzen, marke) => instanzen.reduce((summe, srv) => summe + srv.stdout.split(marke).length - 1, 0);
const LADEN_FEHLT = "[el-vorspann] ereignis fehlgeschlagen call=";

test("Fehlt die Zeile in der Datenbank, endet der Anruf auf Instanz B mit zustand_fehlt und das Bein ist aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, {}, async ({ a, b, sql, signer, aufrufe, sobald }) => {
    assert.equal((await platziere(a)).status, HTTP_OK);
    const callId = await callIdVon(sql);
    await sql("DELETE FROM vorspann_zustand WHERE call_id = $1", [callId]);
    assert.equal((await ereignis(signer, b, { callId, art: "call.answered" })).status, HTTP_OK);
    await sobald(async () => (await sql(STATUS_SQL, [callId])).rows[0].status === "failed");
    assert.deepEqual((await sql(STATUS_SQL, [callId])).rows, [{ status: "failed", failure_reason: "zustand_fehlt" }]);
    await sobald(() => zaehleMarke([a, b], `${ZUSTAND_FEHLT} call=${callId}`) >= 1);
    assert.equal(zaehleMarke([a, b], `${ZUSTAND_FEHLT} call=${callId}`), 1);
    await sobald(() => aufrufe.auflegen.some((url) => url.includes(CALLEE_BEIN)));
    assert.deepEqual(aufrufe.wiedergaben, []);
  });
});

test("Ist die Zeile nicht lesbar, bekommt Telnyx 503, bleibt der Anruf aktiv, nichts wird aufgelegt und nichts als fehlender Zustand behandelt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, {}, async ({ a, b, sql, signer, aufrufe, sobald }) => {
    assert.equal((await platziere(a)).status, HTTP_OK);
    const callId = await callIdVon(sql);
    await sql("ALTER TABLE vorspann_zustand RENAME COLUMN stand TO stand_unlesbar");
    assert.equal((await ereignis(signer, b, { callId, art: "call.answered" })).status, HTTP_NICHT_ERREICHBAR);
    await sobald(() => b.stdout.includes(`${LADEN_FEHLT}${callId}`));
    assert.deepEqual((await sql(STATUS_SQL, [callId])).rows, [{ status: "active", failure_reason: null }]);
    assert.equal(zaehleMarke([a, b], ZUSTAND_FEHLT), 0);
    assert.deepEqual(aufrufe.auflegen, []);
    assert.deepEqual(aufrufe.wiedergaben, []);
  });
});

const verarbeitet = (srv, callId, name) => srv.stdout.split(`[vorspann] verarbeitet ${JSON.stringify({ callId, ereignis: name })}`).length - 1;

function meldeEreignis({ signer, srv, callId }, { art, payload }) {
  const rumpf = JSON.stringify({ data: { id: `evt-6579-${art}-${callId}-${payload.call_control_id}`, event_type: art, payload } });
  const zeitstempel = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf), "telnyx-timestamp": zeitstempel },
    body: rumpf,
  });
}

async function platziereOhneZustand({ a, sql }) {
  assert.equal((await platziere(a)).status, HTTP_OK);
  const callId = await callIdVon(sql);
  await sql("DELETE FROM vorspann_zustand WHERE call_id = $1", [callId]);
  return callId;
}

test("Ohne Zustandszeile beendet ein unbekanntes, kennungsloses oder fremdes Ereignis oder die Meldung angelegt den Anruf nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, {}, async (lauf) => {
    const { b, sql, signer, aufrufe, sobald } = lauf;
    const callId = await platziereOhneZustand(lauf);
    const pruefe = async ({ art, payload, name, mal }) => {
      assert.equal((await meldeEreignis({ signer, srv: b, callId }, { art, payload })).status, HTTP_OK);
      await sobald(() => verarbeitet(b, callId, name) === mal);
      assert.deepEqual((await sql(STATUS_SQL, [callId])).rows, [{ status: "active", failure_reason: null }], art);
    };
    await pruefe({ art: "call.bridged", payload: { call_control_id: CALLEE_BEIN }, name: null, mal: 1 });
    await pruefe({ art: "call.initiated", payload: { call_control_id: CALLEE_BEIN }, name: "angelegt", mal: 1 });
    await pruefe({ art: "call.answered", payload: { call_control_id: "cc_fremd" }, name: "abgehoben", mal: 1 });
    await sql("UPDATE call SET call_control_id = NULL, el_call_control_id = NULL WHERE id = $1", [callId]);
    await pruefe({ art: "call.answered", payload: {}, name: "abgehoben", mal: 2 });
    assert.equal(zaehleMarke([b], ZUSTAND_FEHLT), 0);
    assert.deepEqual(aufrufe.auflegen, []);
  });
});

const SEIT_EINER_MINUTE_ABGEHOBEN_SQL = `UPDATE call SET answered_at = to_char((started_at::timestamptz - interval '1 minute') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') WHERE id = $1`;
const BUCHUNGEN_SQL = "SELECT id, quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";

test("Fuehrt die Datenbank einen hier beendeten Anruf wieder als laufend, beendet ihn das naechste Auflegen, und es bleibt bei der einen Buchung", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, {}, async (lauf) => {
    const { a, sql, signer } = lauf;
    const callId = await platziereOhneZustand(lauf);
    await sql(SEIT_EINER_MINUTE_ABGEHOBEN_SQL, [callId]);
    const abbruch = await abrufMitFrist(`${a.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
    assert.equal(abbruch.status, HTTP_OK);
    await a.hintergrund.abwarten();
    const { rows: gebucht } = await sql(BUCHUNGEN_SQL, [callId]);
    assert.equal(gebucht.length, 1, "Vorbedingung: der Abbruch hat die Minuten einmal gebucht");
    await sql("UPDATE call SET status = 'active', ended_at = NULL WHERE id = $1", [callId]);
    assert.equal((await ereignis(signer, a, { callId, art: "call.hangup" })).status, HTTP_OK);
    await a.hintergrund.abwarten();
    assert.equal((await sql(STATUS_SQL, [callId])).rows[0].status, "failed", "das Auflegen beendet den wieder laufenden Anruf");
    assert.deepEqual((await sql(BUCHUNGEN_SQL, [callId])).rows, gebucht, "das zweite Ende bucht den Anruf kein zweites Mal");
  });
});

const NEUANLAGE_SPERREN_SQL = `CREATE FUNCTION anrufzeile_bleibt_weg() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
  CREATE TRIGGER anrufzeile_bleibt_weg BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION anrufzeile_bleibt_weg()`;

async function loescheAnrufzeileEndgueltig(sql, callId) {
  await sql(NEUANLAGE_SPERREN_SQL);
  await sql("DELETE FROM call WHERE id = $1", [callId]);
}

test("Fehlt die Anrufzeile in der Datenbank, antwortet eine andere Instanz auf das Auflegen mit 200, legt keine Leitung auf und legt den Anruf nicht neu an", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, {}, async (lauf) => {
    const { b, sql, signer, aufrufe } = lauf;
    const callId = await platziereOhneZustand(lauf);
    await loescheAnrufzeileEndgueltig(sql, callId);
    assert.equal((await ereignis(signer, b, { callId, art: "call.hangup" })).status, HTTP_OK);
    await b.hintergrund.abwarten();
    assert.deepEqual(aufrufe, { wiedergaben: [], auflegen: [] });
    assert.deepEqual((await sql("SELECT id FROM call WHERE id = $1", [callId])).rows, []);
  });
});
