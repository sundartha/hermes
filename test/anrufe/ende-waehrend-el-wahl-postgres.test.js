import assert from "node:assert/strict";
import test from "node:test";

import { POSTGRES_VARIABLE, adresseFuer, mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { calleeVon, elVon } from "./el-bein-attrappe.js";
import { hoechstdauerFaellig, postgresVorhanden } from "./hermes-mit-postgres.js";
import { HTTP_OK, ereignis } from "./vorspann-zwei-instanzen-hilfen.js";
import { ENDE_SQL, REIHENFOLGEN, ZEITGRENZE_MS, auflegenJeBein, bisAllesVerarbeitet, mitLaufenderElWahl, speichereInReihenfolge } from "./waehrend-el-wahl-hilfen.js";

const ZUSTAND_LOESCHEN_SQL = "DELETE FROM vorspann_zustand WHERE call_id = $1";
const KURZER_FRISTEN_TAKT = Object.freeze({ FRISTEN_TAKT_MS: "40" });

const angerufenerLegtAuf = ({ a, signer, callId }) =>
  ereignis(signer, a, { callId, art: "call.hangup", kennung: "auf", leitung: calleeVon(callId) });

function hoechstdauerLaeuftAb(t, { db, ziel, aenderungen }) {
  const datenbank = new URL(db.adresse).pathname.slice(1);
  return mitVerbindung(adresseFuer(process.env[POSTGRES_VARIABLE], datenbank), (eigene) =>
    hoechstdauerFaellig((text, werte) => eigene.query(text, werte), ziel, { t, aenderungen }),
  );
}

async function speichereNachHoechstdauer(t, lage) {
  const { sql, callId, warten, elAntwort } = lage;
  await hoechstdauerLaeuftAb(t, lage);
  await warten(t, async () => {
    const { rows } = await sql(ENDE_SQL, [callId]);
    return rows[0].status !== "active";
  });
  elAntwort.oeffne();
}

for (const { name, kennungZuerst } of REIHENFOLGEN) {
  test(`8779: legt der Angerufene auf, waehrend Hermes ElevenLabs waehlt, und ${name}, wird nur noch die ElevenLabs-Leitung aufgelegt, genau einmal`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (!postgresVorhanden()) return;
    await mitLaufenderElWahl(t, {}, async (lage) => {
      const { sql, callId, pfade } = lage;
      const antwort = await speichereInReihenfolge(t, lage, { kennungZuerst, beende: () => angerufenerLegtAuf(lage) });
      assert.equal(antwort.status, HTTP_OK);
      await bisAllesVerarbeitet(t, lage);
      assert.deepEqual(auflegenJeBein(pfade), { [elVon(callId)]: 1 }, "Auflegebefehle an den Anbieter je Leitung");
      assert.deepEqual((await sql(ENDE_SQL, [callId])).rows, [{ status: "completed", failure_reason: null }]);
    });
  });

  test(`8779: fehlt der gespeicherte Zustand, wenn der Angerufene waehrend der ElevenLabs-Wahl auflegt, und ${name}, wird jede der zwei Leitungen genau einmal aufgelegt`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (!postgresVorhanden()) return;
    await mitLaufenderElWahl(t, {}, async (lage) => {
      const { sql, callId, pfade } = lage;
      assert.equal((await sql(ZUSTAND_LOESCHEN_SQL, [callId])).rowCount, 1, "Testaufbau: der Zustand war gespeichert");
      const antwort = await speichereInReihenfolge(t, lage, { kennungZuerst, beende: () => angerufenerLegtAuf(lage) });
      assert.equal(antwort.status, HTTP_OK);
      await bisAllesVerarbeitet(t, lage);
      assert.deepEqual(auflegenJeBein(pfade), { [calleeVon(callId)]: 1, [elVon(callId)]: 1 }, "Auflegebefehle an den Anbieter je Leitung");
      assert.deepEqual((await sql(ENDE_SQL, [callId])).rows, [{ status: "failed", failure_reason: "zustand_fehlt" }]);
    });
  });
}

async function pruefeEndeAnDerHoechstdauer(t, lage) {
  const { sql, callId, pfade } = lage;
  await bisAllesVerarbeitet(t, lage);
  assert.deepEqual(auflegenJeBein(pfade), { [calleeVon(callId)]: 1, [elVon(callId)]: 1 }, "Auflegebefehle an den Anbieter je Leitung");
  assert.deepEqual((await sql(ENDE_SQL, [callId])).rows, [{ status: "completed", failure_reason: "max-duration-cap" }]);
}

test("8779: laeuft die Hoechstdauer ab, waehrend Hermes ElevenLabs waehlt, und speichert Hermes die ElevenLabs-Leitung kurz vor dem Ende, werden beide Leitungen genau einmal aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitLaufenderElWahl(t, { env: KURZER_FRISTEN_TAKT }, async (lage) => {
    await speichereInReihenfolge(t, lage, { kennungZuerst: true, beende: () => hoechstdauerLaeuftAb(t, lage) });
    await pruefeEndeAnDerHoechstdauer(t, lage);
  });
});

test("8779: laeuft die Hoechstdauer ab, waehrend Hermes ElevenLabs waehlt, und speichert Hermes die ElevenLabs-Leitung kurz nach dem Ende, werden beide Leitungen genau einmal aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitLaufenderElWahl(t, { env: KURZER_FRISTEN_TAKT }, async (lage) => {
    await speichereNachHoechstdauer(t, lage);
    await pruefeEndeAnDerHoechstdauer(t, lage);
  });
});
