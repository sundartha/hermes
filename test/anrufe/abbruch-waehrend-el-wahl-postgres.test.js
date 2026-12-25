import assert from "node:assert/strict";
import test from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { calleeVon, elVon } from "./el-bein-attrappe.js";
import { postgresVorhanden } from "./hermes-mit-postgres.js";
import { GEWAEHLT_SQL, HTTP_OK } from "./vorspann-zwei-instanzen-hilfen.js";
import { ENDE_SQL, REIHENFOLGEN, ZEITGRENZE_MS, auflegenJeBein, bisAllesVerarbeitet, mitLaufenderElWahl, speichereInReihenfolge } from "./waehrend-el-wahl-hilfen.js";

async function brecheAb(srv, callId) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return { status: antwort.status, koerper: await antwort.json() };
}

for (const { name, kennungZuerst } of REIHENFOLGEN) {
  test(`8779: bricht der Kunde ab, waehrend Hermes ElevenLabs waehlt, und ${name}, wird jede der zwei Leitungen genau einmal aufgelegt`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (!postgresVorhanden()) return;
    await mitLaufenderElWahl(t, {}, async (lage) => {
      const { sql, callId, pfade } = lage;
      const antwort = await speichereInReihenfolge(t, lage, { kennungZuerst, beende: () => brecheAb(lage.a, callId) });
      await bisAllesVerarbeitet(t, lage);
      assert.deepEqual(auflegenJeBein(pfade), { [calleeVon(callId)]: 1, [elVon(callId)]: 1 }, "Auflegebefehle an den Anbieter je Leitung");
      assert.deepEqual(antwort, { status: HTTP_OK, koerper: { status: "cancelled" } });
      assert.deepEqual((await sql(ENDE_SQL, [callId])).rows, [{ status: "cancelled", failure_reason: null }]);
    });
  });
}

test("8779: bricht der Kunde nach dem Abheben ab, bevor die Wahl des Angerufenen beantwortet ist, und wird die Leitung zu ElevenLabs kurz vor dem Ende gespeichert, wird jede der zwei Leitungen genau einmal aufgelegt und der Kunde bekommt einen bestaetigten Abbruch", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitLaufenderElWahl(t, { angerufenerBekannt: false }, async (lage) => {
    const { sql, callId, pfade } = lage;
    assert.deepEqual((await sql(GEWAEHLT_SQL, [callId])).rows, [{ call_control_id: calleeVon(callId) }], "Testaufbau: die Leitung des Angerufenen ist seit dem Abheben gespeichert");
    const antwort = await speichereInReihenfolge(t, lage, { kennungZuerst: true, beende: () => brecheAb(lage.a, callId) });
    await bisAllesVerarbeitet(t, lage);
    assert.deepEqual(auflegenJeBein(pfade), { [calleeVon(callId)]: 1, [elVon(callId)]: 1 }, "Auflegebefehle an den Anbieter je Leitung");
    assert.deepEqual(antwort, { status: HTTP_OK, koerper: { status: "cancelled" } });
  });
});
