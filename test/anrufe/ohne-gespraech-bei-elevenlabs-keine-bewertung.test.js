import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { seedCall } from "../helpers.js";
import { folgenVon } from "./gespraech-nach-auflegen.js";
import { ANRUF_ANLEGEN_SQL, GESPRAECH, MINUTE_MS, STUNDE_MS, ZEILE_ANLEGEN_SQL, starteMinutenlauf } from "./transkript-lauf-hilfen.js";
import { transkriptGeschlossen } from "./transkript-protokoll.js";
import { eingehend, endeVon, endstatus, ergebnisVon, minutenlauf, starteWelt, verbunden, warte } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const BETREIBER = seedCall().tenantId;
const OHNE_GESPRAECH_SQL = "UPDATE call SET elevenlabs_conversation_id = NULL, bridged_at = NULL WHERE id = $1";
const BEENDEN_SQL = "UPDATE call SET status = 'completed', ended_at = $2, elevenlabs_conversation_id = $3 WHERE id = $1";

let welt;

before(async () => {
  welt = await starteWelt();
}, START);

after(() => welt?.stop());

const isoZeit = (ms) => new Date(ms).toISOString();
const zeilenVon = async (callId) => (await folgenVon(welt.srv.sql, callId)).zeilen;

async function sprich(callId, um) {
  for (const { role, text } of GESPRAECH) await welt.srv.sql(ZEILE_ANLEGEN_SQL, [callId, BETREIBER, role, `${text} Vorgang ${callId}.`, um]);
}

async function erwarteNieBewertet(callId) {
  assert.equal(welt.modell.aufrufe(callId).length, 0, "ohne fertiges Gespräch bei ElevenLabs gibt es keine bezahlte Bewertung");
  const { result_pending, result_summary } = await ergebnisVon(welt, callId);
  assert.deepEqual({ result_pending, result_summary }, { result_pending: false, result_summary: null }, "der Kunde wartet nicht auf ein Ergebnis, das nie kommt");
}

for (const { richtung, id, lege } of [
  { richtung: "ausgehender", id: "call_ohne_kennung_ausgehend", lege: async (callId) => {
    await verbunden(welt, callId);
    await welt.srv.sql(OHNE_GESPRAECH_SQL, [callId]);
  } },
  { richtung: "eingehender", id: "call_ohne_kennung_eingehend", lege: (callId) => eingehend(welt, callId, { mitGespraech: false }) },
])
  test(`endet ein ${richtung} Anruf, zu dem es kein Gespräch bei ElevenLabs gibt, bewertet Hermes ihn weder beim Auflegen noch später und löscht sein Transkript`, GRENZE, async (t) => {
    await lege(id);
    await sprich(id, isoZeit(welt.jetztMs));
    assert.equal(await endstatus(welt, id), HTTP_OK);
    assert.equal((await endeVon(welt, id)).status, "completed", "Vorbedingung: der Anruf ist regulär beendet");
    await welt.srv.hintergrund.abwarten();
    await erwarteNieBewertet(id);
    assert.equal(await zeilenVon(id), 0, "mit dem Abschluss ist das Transkript gelöscht");
    await welt.vergehen(3 * MINUTE_MS);
    await minutenlauf(t, welt);
    await minutenlauf(t, welt);
    await erwarteNieBewertet(id);
  });

for (const { fall, id, gespraech } of [
  { fall: "ohne Gespräch bei ElevenLabs", id: "call_abgestuerzt_ohne_kennung", gespraech: null },
  { fall: "aus der Zeit, als Hermes noch gleich beim Auflegen bewertete", id: "call_abgestuerzt_mit_kennung", gespraech: "conv_call_abgestuerzt_mit_kennung" },
])
  test(`fiel der Abschluss eines beendeten Anrufs ${fall} aus, holt ihn der Minutenlauf nicht mit einer Bewertung nach; nach 24 Stunden löscht er das Transkript`, GRENZE, async (t) => {
    const ende = welt.jetztMs;
    const beginn = isoZeit(ende - 5 * MINUTE_MS);
    await welt.srv.sql(ANRUF_ANLEGEN_SQL, [id, BETREIBER, beginn]);
    await sprich(id, beginn);
    await welt.srv.sql(BEENDEN_SQL, [id, isoZeit(ende), gespraech]);

    await welt.vergehen(3 * MINUTE_MS);
    await minutenlauf(t, welt);
    await minutenlauf(t, welt);
    assert.equal(welt.modell.aufrufe(id).length, 0, "bewertet wird nur nach dem fertigen Gespräch bei ElevenLabs, nicht aus gespeicherten Zeilen");
    assert.equal(await zeilenVon(id), GESPRAECH.length, "Vorbedingung: vor Ablauf der 24 Stunden steht das Transkript noch");

    await welt.vergehen(24 * STUNDE_MS);
    starteMinutenlauf(welt.srv);
    await warte(t, welt, { worauf: `das Transkript von ${id} ist 24 Stunden nach dem Anruf gelöscht`, bis: () => transkriptGeschlossen(welt.srv.sql, id) });
    assert.equal(await zeilenVon(id), 0);
    assert.equal(welt.modell.aufrufe(id).length, 0);
  });
