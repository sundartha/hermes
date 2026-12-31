import assert from "node:assert/strict";
import { test } from "node:test";

import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrStellen, uhrVorstellen } from "../helpers/test-uhr.js";
import { CALLEE_BEIN, ereignis as meldeEreignis, starteAnbieter, wartenAuf } from "./vorspann-zwei-instanzen-hilfen.js";
import { mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 120_000;
const MS_JE_S = 1000;
const KLINGELFRIST_MS = 75_000;
const HTTP_OK = 200;
const STATUS_SQL = "SELECT status, failure_reason FROM call WHERE id = $1";
const ZIEL = "+4915112399021";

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
  await mitZweiHermesAufPostgres(t, { env, aenderungen: true }, async (instanzen) => {
    const beginn = new Date(nowSeconds() * MS_JE_S).toISOString();
    for (const instanz of [instanzen.a, instanzen.b]) {
      await instanz.hintergrund.anhalten();
      await uhrStellen(instanz, beginn);
    }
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

async function zeitVergehtBeimKlingeln(instanzen, ms) {
  for (const instanz of instanzen) await uhrVorstellen(instanz, ms);
  for (const instanz of instanzen) await instanz.hintergrund.starte("fristen");
}

const anrufstand = async (sql, callId) => (await sql(STATUS_SQL, [callId])).rows;

test("5928-4c K7: ist A beendet und wurde nicht abgehoben, legt B das Bein nach der Klingelfrist auf und vermerkt no-answer", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async ({ a, b, sql, aufrufe }) => {
    const callId = await platziere(a, sql);
    await beendeInstanz(a);

    await zeitVergehtBeimKlingeln([b], KLINGELFRIST_MS - 1);
    assert.deepEqual(await anrufstand(sql, callId), [{ status: "active", failure_reason: null }], "1 ms vor Ablauf der Klingelfrist klingelt es weiter");
    assert.deepEqual(aufrufe.auflegen, [], "1 ms vor Ablauf der Klingelfrist ist nicht aufgelegt");

    await zeitVergehtBeimKlingeln([b], 1);
    assert.deepEqual(await anrufstand(sql, callId), [{ status: "failed", failure_reason: "no-answer" }]);
    assert.deepEqual(aufrufe.auflegen, [`/v2/calls/${CALLEE_BEIN}/actions/hangup`]);
  });
});

test("5928-4c K7: hebt der Angerufene vor der Klingelfrist ab, bleibt der Anruf nach ihrem Ablauf aktiv und keine Instanz legt auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async ({ a, b, sql, signer, aufrufe, warteBis }) => {
    const callId = await platziere(a, sql);
    await zeitVergehtBeimKlingeln([a, b], KLINGELFRIST_MS - 1);
    assert.equal((await meldeEreignis(signer, b, { callId, art: "call.answered", kennung: "k" })).status, HTTP_OK);
    await warteBis(t, () => aufrufe.wiedergaben.length === 1);

    await zeitVergehtBeimKlingeln([a, b], 1);

    assert.deepEqual(await anrufstand(sql, callId), [{ status: "active", failure_reason: null }]);
    assert.deepEqual(aufrufe.auflegen, [], "keine Instanz legt das laufende Gespraech auf");
  });
});
