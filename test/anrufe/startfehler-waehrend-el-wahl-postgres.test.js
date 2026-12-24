import assert from "node:assert/strict";
import test from "node:test";

import { abrufMitFrist, fristSignal } from "../gemeinsam/antwortfrist.mjs";
import { calleeVon, elVon } from "./el-bein-attrappe.js";
import { postgresVorhanden } from "./hermes-mit-postgres.js";
import { EL_BEIN_SQL, GEWAEHLT_SQL, HTTP_OK, ereignis, istVerarbeitet } from "./vorspann-zwei-instanzen-hilfen.js";
import { ENDE_SQL, ZEITGRENZE_MS, auflegenJeBein, bisAllesVerarbeitet, mitLaufenderElWahl, speichereInReihenfolge } from "./waehrend-el-wahl-hilfen.js";

const HTTP_BAD_GATEWAY = 502;

async function bisAufgelegt({ warten, pfade }, beine) {
  const signal = fristSignal();
  await warten({ signal }, () => beine.every((bein) => auflegenJeBein(pfade)[bein])).catch((fehler) => {
    if (!signal.aborted) throw fehler;
  });
}

async function pruefeJeLeitungEinmalAufgelegt(t, lage) {
  const { a, signer, callId, pfade, warten } = lage;
  const beine = [calleeVon(callId), elVon(callId)];
  await bisAllesVerarbeitet(t, lage);
  await bisAufgelegt(lage, beine);
  assert.equal((await ereignis(signer, a, { callId, art: "call.hangup", kennung: "auf", leitung: calleeVon(callId) })).status, HTTP_OK);
  await warten(t, () => istVerarbeitet(a, callId, "aufgelegt"));
  assert.deepEqual(auflegenJeBein(pfade), Object.fromEntries(beine.map((bein) => [bein, 1])), "Auflegebefehle an den Anbieter je Leitung");
}

const pruefeFehlerantwort = (antwort) => assert.equal(antwort.status, HTTP_BAD_GATEWAY, "der Kunde erfaehrt, dass der Start gescheitert ist");

async function pruefeStartfehler({ sql, callId }, antwort) {
  pruefeFehlerantwort(antwort);
  assert.deepEqual((await sql(ENDE_SQL, [callId])).rows, [{ status: "failed", failure_reason: "result-unknown:start-500" }]);
}

async function mitAbgehobenemAnrufOhneWahlantwort(t, lauf) {
  await mitLaufenderElWahl(t, { angerufenerBekannt: false }, async (lage) => {
    assert.deepEqual((await lage.sql(GEWAEHLT_SQL, [lage.callId])).rows, [{ call_control_id: null }], "Testaufbau: die Wahl des Angerufenen ist noch nicht beantwortet");
    await lauf(lage);
  });
}

test("8779: scheitert die Wahl, obwohl der Angerufene schon abgehoben hat, und speichert Hermes die ElevenLabs-Leitung kurz vor dem Ende, wird jede der zwei Leitungen genau einmal aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAbgehobenemAnrufOhneWahlantwort(t, async (lage) => {
    const antwort = await speichereInReihenfolge(t, lage, { kennungZuerst: true, beende: lage.startScheitert });
    await pruefeJeLeitungEinmalAufgelegt(t, lage);
    await pruefeStartfehler(lage, antwort);
  });
});

test("8779: scheitert die Wahl, obwohl der Angerufene schon abgehoben hat, und antwortet ElevenLabs erst nach dem Ende, wird jede der zwei Leitungen genau einmal aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAbgehobenemAnrufOhneWahlantwort(t, async (lage) => {
    const antwort = await lage.startScheitert();
    lage.elAntwort.oeffne();
    await pruefeJeLeitungEinmalAufgelegt(t, lage);
    await pruefeStartfehler(lage, antwort);
  });
});

test("8779: bricht der Kunde nach dem Abheben ab und scheitert die Wahl erst danach, wird jede der zwei Leitungen genau einmal aufgelegt und der Anruf bleibt abgebrochen", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAbgehobenemAnrufOhneWahlantwort(t, async (lage) => {
    const { a, sql, callId, elAntwort, warten } = lage;
    elAntwort.oeffne();
    await warten(t, async () => (await sql(EL_BEIN_SQL, [callId])).rows[0].el_call_control_id === elVon(callId));
    const abbruch = await abrufMitFrist(`${a.localUrl}/api/calls/${callId}/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(abbruch.status, HTTP_OK);
    const antwort = await lage.startScheitert();
    await pruefeJeLeitungEinmalAufgelegt(t, lage);
    pruefeFehlerantwort(antwort);
    assert.equal((await sql(ENDE_SQL, [callId])).rows[0].status, "cancelled");
  });
});
