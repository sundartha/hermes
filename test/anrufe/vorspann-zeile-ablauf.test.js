import assert from "node:assert/strict";
import test from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeTelnyxSigner } from "../helpers.js";
import { mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";
import { HTTP_OK, ZIEL, ereignis, starteAnbieter, wartenAuf } from "./vorspann-zwei-instanzen-hilfen.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const ZEITGRENZE_MS = 120_000;
const KLINGEL_S = 75;
const PUFFER_S = 30;
const TAKT_PUFFER_S = 30;
const TOLERANZ_S = 20;
const ZEILE_SQL = "SELECT extract(epoch FROM expires_at - now()) AS rest_s FROM vorspann_zustand WHERE call_id = $1";
const ID_SQL = "SELECT id FROM call WHERE to_e164 = $1";

async function mitFristen(t, fristen, lauf) {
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
    ...fristen,
  };
  await mitZweiHermesAufPostgres(t, { env, aenderungen: true }, (instanzen) => {
    const quellen = [instanzen.aenderungen, instanzen.a.ereignisse, instanzen.b.ereignisse, attrappe.ereignisse];
    return lauf({ ...instanzen, signer, aufrufe, warteBis: wartenAuf(quellen) });
  });
}

async function waehle(t, { a, sql, warteBis }) {
  const start = await abrufMitFrist(`${a.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: ZIEL, objective: "Termin am Donnerstag vereinbaren", opening_sentence: satzAusAuftrag("Termin am Donnerstag vereinbaren") }),
  });
  assert.equal(start.status, HTTP_OK);
  const { rows } = await sql(ID_SQL, [ZIEL]);
  assert.equal(rows.length, 1);
  const zeilen = async () => (await sql(ZEILE_SQL, [rows[0].id])).rows;
  await warteBis(t, async () => (await zeilen()).length === 1);
  return rows[0].id;
}

const restS = async (sql, callId) => Number((await sql(ZEILE_SQL, [callId])).rows[0].rest_s);

function pruefeRest(rest, erwartetS) {
  assert.ok(rest > erwartetS - TOLERANZ_S, `Rest ${rest} s liegt unter ${erwartetS - TOLERANZ_S} s`);
  assert.ok(rest <= erwartetS, `Rest ${rest} s liegt ueber ${erwartetS} s`);
}

test("Der Zustand eines Anrufs überlebt lange Fristen: nach dem Wählen Klingeln plus 120 s, nach dem Abheben die 120 s ab dann", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitFristen(t, { VORSPANN_WIEDERGABE_FRIST_MS: "120000", EL_BRIDGE_START_DEADLINE_MS: "120000" }, async (srv) => {
    const callId = await waehle(t, srv);
    pruefeRest(await restS(srv.sql, callId), KLINGEL_S + 120 + PUFFER_S + TAKT_PUFFER_S);

    assert.equal((await ereignis(srv.signer, srv.b, { callId, art: "call.answered", kennung: "ab" })).status, HTTP_OK);
    await srv.warteBis(t, () => srv.aufrufe.wiedergaben.length === 1);
    const rest = await restS(srv.sql, callId);
    assert.ok(rest > 120 + PUFFER_S - TOLERANZ_S, `Rest ${rest} s endet vor dem Fristende ab Abheben`);
  });
});
