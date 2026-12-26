import assert from "node:assert/strict";
import { test } from "node:test";

import { makeTelnyxSigner } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ereignis as meldeEreignis, starteAnbieter, wartenAuf } from "./vorspann-zwei-instanzen-hilfen.js";
import { mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 120_000;
const TAKT_MS = 200;
const HTTP_OK = 200;
const KLINGEL_STEHT_SQL = "SELECT call_id FROM anruf_frist WHERE call_id = $1 AND art = 'klingel'";
const STATUS_SQL = "SELECT status, failure_reason FROM call WHERE id = $1";
const ZIEL = "+4915112399021";

async function mitAnbieter(t, zusatz, lauf) {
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
    ...zusatz,
  };
  await mitZweiHermesAufPostgres(t, { env, aenderungen: true }, (instanzen) => {
    const quellen = [instanzen.aenderungen, instanzen.a.ereignisse, instanzen.b.ereignisse, attrappe.ereignisse];
    return lauf({ ...instanzen, signer, aufrufe, warteBis: wartenAuf(quellen) });
  });
}

async function platziere(a, sql) {
  const start = await abrufMitFrist(`${a.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: ZIEL, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
  });
  assert.equal(start.status, HTTP_OK);
  const { rows } = await sql("SELECT id FROM call WHERE to_e164 = $1", [ZIEL]);
  assert.equal(rows.length, 1);
  return rows[0].id;
}

async function beendeInstanz(srv) {
  const beendet = new Promise((fertig) => srv.child.once("exit", fertig));
  srv.child.kill("SIGTERM");
  await beendet;
}

test("5928-4c K7: ist A beendet und wurde nicht abgehoben, legt B das Bein nach der Klingelfrist auf und vermerkt no-answer", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, { VORSPANN_KLINGEL_FRIST_MS: "2500", FRISTEN_TAKT_MS: String(TAKT_MS) }, async ({ a, sql, aufrufe, warteBis }) => {
    const callId = await platziere(a, sql);
    await beendeInstanz(a);
    await warteBis(t, () => aufrufe.auflegen.length === 1);
    const [anruf] = await warteBis(t, async () => {
      const zeilen = (await sql(STATUS_SQL, [callId])).rows;
      return zeilen[0]?.status === "failed" ? zeilen : null;
    });
    assert.equal(anruf.failure_reason, "no-answer");
    assert.ok(aufrufe.auflegen[0].includes("cc_callee_spaet"));
  });
});

test("5928-4c K7: hebt der Angerufene vor der Klingelfrist ab, bleibt der Anruf nach ihrem Ablauf aktiv und keine Instanz legt auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, { VORSPANN_KLINGEL_FRIST_MS: "2500", FRISTEN_TAKT_MS: String(TAKT_MS) }, async ({ a, b, sql, signer, aufrufe, warteBis }) => {
    const callId = await platziere(a, sql);
    assert.equal((await sql(KLINGEL_STEHT_SQL, [callId])).rows.length, 1, "nach dem Wählen muss die Klingelfrist stehen");
    assert.equal((await meldeEreignis(signer, b, { callId, art: "call.answered", kennung: "k" })).status, HTTP_OK);
    await warteBis(t, () => aufrufe.wiedergaben.length === 1);
    await warteBis(t, async () => (await sql(KLINGEL_STEHT_SQL, [callId])).rows.length === 0);
    assert.deepEqual((await sql(STATUS_SQL, [callId])).rows, [{ status: "active", failure_reason: null }]);
    assert.deepEqual(aufrufe.auflegen, []);
  });
});
