import assert from "node:assert/strict";
import test from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { nowSeconds } from "../helpers.js";
import { postgresVorhanden } from "./hermes-mit-postgres.js";
import { CALLEE_BEIN, EL_BEIN, HTTP_OK, bisWartende, elAuflegen, istVerarbeitet, mitAnbieter as mitAnbieterMitStandardfrist, mitFremdemWartenden, platziereUndHebeAb, zaehleMarke } from "./vorspann-zwei-instanzen-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const ZUGRIFFSFRIST_MS = 10_000;
const GROSSE_ZUGRIFFSFRIST = { WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS: String(ZUGRIFFSFRIST_MS) };
const mitAnbieter = (t, lauf) => mitAnbieterMitStandardfrist(t, lauf, GROSSE_ZUGRIFFSFRIST);
const ZEILE_SPERREN_SQL = "SELECT 1 FROM vorspann_zustand WHERE call_id = $1 FOR UPDATE";
const AUFGELEGT_SETZEN_SQL = "UPDATE vorspann_zustand SET aufgelegt = $2::jsonb WHERE call_id = $1";
const calleeAuflegen = (aufrufe) => aufrufe.auflegen.filter((url) => url.includes(CALLEE_BEIN));

function hangup(signer, srv, { callId, bein }) {
  const rumpf = JSON.stringify({
    data: { id: `evt-hangup-${callId}-${bein}`, event_type: "call.hangup", payload: { call_control_id: bein, status: "ok" } },
  });
  const zeitstempel = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf), "telnyx-timestamp": zeitstempel },
    body: rumpf,
  }, { wartezeitMs: ZUGRIFFSFRIST_MS });
}

async function hangupMitZwischenaenderung(t, { a, sql, sperren, signer, aufrufe, warteBis }, { vorher, bein }) {
  const { callId } = await platziereUndHebeAb(t, { a, b: a, sql, signer, aufrufe, warteBis });
  await sql(AUFGELEGT_SETZEN_SQL, [callId, JSON.stringify([vorher])]);
  await sql("BEGIN");
  await sql(ZEILE_SPERREN_SQL, [callId]);
  const antwort = hangup(signer, a, { callId, bein });
  await bisWartende(t, { sql, sperren }, 1);
  await sql(AUFGELEGT_SETZEN_SQL, [callId, "[]"]);
  await sql("COMMIT");
  assert.equal((await antwort).status, HTTP_OK);
}

test("Hangup des Callee-Beins legt das EL-Bein auf, auch wenn eine andere Instanz es nach dem Laden aus aufgelegt herausgenommen hat", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async (srv) => {
    await hangupMitZwischenaenderung(t, srv, { vorher: EL_BEIN, bein: CALLEE_BEIN });
    await srv.warteBis(t, () => elAuflegen(srv.aufrufe).length === 1);
  });
});

test("Hangup des EL-Beins legt das Callee-Bein auf, auch wenn eine andere Instanz es nach dem Laden aus aufgelegt herausgenommen hat", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async (srv) => {
    await hangupMitZwischenaenderung(t, srv, { vorher: CALLEE_BEIN, bein: EL_BEIN });
    await srv.warteBis(t, () => calleeAuflegen(srv.aufrufe).length === 1);
  });
});

test("Hangup eines Beins legt das andere Bein nicht noch einmal auf, wenn es wirklich schon aufgelegt ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async ({ a, sql, signer, aufrufe, warteBis }) => {
    const { callId } = await platziereUndHebeAb(t, { a, b: a, sql, signer, aufrufe, warteBis });
    await sql(AUFGELEGT_SETZEN_SQL, [callId, JSON.stringify([EL_BEIN])]);
    assert.equal((await hangup(signer, a, { callId, bein: CALLEE_BEIN })).status, HTTP_OK);
    await warteBis(t, async () => (await sql("SELECT count(*)::int AS anzahl FROM vorspann_zustand WHERE call_id = $1", [callId])).rows[0].anzahl === 0);
    assert.deepEqual(elAuflegen(aufrufe), []);
  });
});

test("Hangup eines Beins, dessen Zeile eine andere Instanz inzwischen entnommen hat, legt kein Bein auf und endet ohne Fehler", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitFremdemWartenden(t, () => mitAnbieter(t, async ({ a, sql, sperren, signer, aufrufe, warteBis }) => {
    const { callId } = await platziereUndHebeAb(t, { a, b: a, sql, signer, aufrufe, warteBis });
    await warteBis(t, () => istVerarbeitet(a, callId, "abgehoben"));
    await sql("BEGIN");
    await sql(ZEILE_SPERREN_SQL, [callId]);
    const antwort = hangup(signer, a, { callId, bein: CALLEE_BEIN });
    await bisWartende(t, { sql, sperren }, 1);
    await sql("DELETE FROM vorspann_zustand WHERE call_id = $1", [callId]);
    await sql("COMMIT");
    assert.equal((await antwort).status, HTTP_OK);
    await warteBis(t, () => a.stdout.includes(`[vorspann] verarbeitet {"callId":"${callId}","ereignis":"aufgelegt"}`));
    assert.equal(zaehleMarke([a], "ereignis fehlgeschlagen"), 0);
    assert.deepEqual(elAuflegen(aufrufe), []);
    assert.deepEqual(calleeAuflegen(aufrufe), []);
  }));
});
