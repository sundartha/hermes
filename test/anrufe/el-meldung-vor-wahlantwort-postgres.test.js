import assert from "node:assert/strict";
import test from "node:test";

import { warteBis } from "../pg-helpers.js";
import { calleeAdresse, calleeVon, elAdresse, elVon, meldeAnAdresse, verbindungen } from "./el-bein-attrappe.js";
import { postgresVorhanden } from "./hermes-mit-postgres.js";
import { istVerarbeitet, zaehleMarke } from "./vorspann-zwei-instanzen-hilfen.js";
import { ENDE_SQL, ZEITGRENZE_MS, auflegenJeBein, mitLaufenderElWahl } from "./waehrend-el-wahl-hilfen.js";

const SPERRE = 9466;
const ERSTE_AENDERUNG_WARTET_SQL = [
  "CREATE SEQUENCE erste_aenderung_9466",
  "GRANT USAGE ON SEQUENCE erste_aenderung_9466 TO PUBLIC",
  `CREATE FUNCTION erste_aenderung_wartet_9466() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval('erste_aenderung_9466') = 1 THEN PERFORM pg_advisory_xact_lock(${SPERRE}); END IF;
      RETURN NULL;
    END $$`,
  `CREATE TRIGGER erste_aenderung_wartet_9466 BEFORE UPDATE ON vorspann_zustand
    FOR EACH STATEMENT EXECUTE FUNCTION erste_aenderung_wartet_9466()`,
];

const ansageEndet = ({ attrappe, signer, callId }, srv) =>
  meldeAnAdresse({ srv, signer }, calleeAdresse(attrappe, callId), { typ: "call.playback.ended", leitung: calleeVon(callId), status: "completed" });
const elNimmtAb = ({ attrappe, signer, callId }, srv) =>
  meldeAnAdresse({ srv, signer }, elAdresse(attrappe, callId), { typ: "call.answered", leitung: elVon(callId) });

const bisAnsageLaeuft = (t, { warten, pfade, callId }) => warten(t, () => pfade.includes(`/v2/calls/${calleeVon(callId)}/actions/playback_start`));

async function pruefeGenauEinmalVerbunden(t, { attrappe, sql, b, callId, elAntwort, warten, pfade }) {
  const genauEine = [{ von: calleeVon(callId), zu: elVon(callId) }];
  assert.deepEqual(verbindungen(attrappe, callId), genauEine, "der Angerufene wird genau einmal mit ElevenLabs verbunden");
  const angenommen = () => zaehleMarke([b], `[vorspann] verarbeitet {"callId":"${callId}","ereignis":"abgehoben"}`);
  const vorWahlantwort = angenommen();
  elAntwort.oeffne();
  await warten(t, () => angenommen() > vorWahlantwort);
  assert.deepEqual(verbindungen(attrappe, callId), genauEine);
  assert.deepEqual(auflegenJeBein(pfade), {}, "keine Leitung wird aufgelegt");
  assert.deepEqual((await sql(ENDE_SQL, [callId])).rows, [{ status: "active", failure_reason: null }]);
}

test("Ein Server wählt ElevenLabs, der andere bekommt die Annahme vor der Wahlantwort: beide Leitungen werden genau einmal verbunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitLaufenderElWahl(t, {}, async (lage) => {
    const { a, callId, warten } = lage;
    await bisAnsageLaeuft(t, lage);
    await elNimmtAb(lage, a);
    await warten(t, () => istVerarbeitet(a, callId, "abgehoben"));
    await ansageEndet(lage, a);
    await warten(t, () => istVerarbeitet(a, callId, "wiedergabe_ende"));
    await pruefeGenauEinmalVerbunden(t, lage);
  });
});

test("Ein Server verarbeitet noch das Ende der Ansage, während sich ElevenLabs zum ersten Mal meldet: der Angerufene wird mit der Leitung zu ElevenLabs verbunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitLaufenderElWahl(t, {}, async (lage) => {
    const { a, b, sql, sperren, callId, warten } = lage;
    await bisAnsageLaeuft(t, lage);
    for (const befehl of ERSTE_AENDERUNG_WARTET_SQL) await sql(befehl);
    await sql("SELECT pg_advisory_lock($1)", [SPERRE]);
    let ansageBestaetigt = false;
    const ansage = ansageEndet(lage, a).then(() => (ansageBestaetigt = true));
    try {
      await warteBis(t, { quellen: [sperren] }, async () => (await sperren.lesen()).sperren.some(({ locktype, objid }) => locktype === "advisory" && Number(objid) === SPERRE));
      await elNimmtAb(lage, b);
      await warten(t, () => istVerarbeitet(b, callId, "abgehoben"));
      assert.equal(ansageBestaetigt, false, "Telnyx bekommt keine Bestaetigung, solange das Ende der Ansage nicht gespeichert ist");
    } finally {
      await sql("SELECT pg_advisory_unlock($1)", [SPERRE]);
    }
    await ansage;
    await warten(t, () => istVerarbeitet(a, callId, "wiedergabe_ende"));
    await pruefeGenauEinmalVerbunden(t, lage);
  });
});
