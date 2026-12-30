import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_OK = 200;
const BEGONNEN_VOR_S = 30;
const BEENDET_VOR_S = 1;
const BEENDET = "call_8555_beendet";
const LAEUFT = "call_8555_laeuft";
const MARKER_BEENDET = "KANARIENVOGEL-8555-beendet";
const MARKER_LAEUFT = "KANARIENVOGEL-8555-laeuft";
const ZEILEN_SQL = "SELECT count(*)::int AS zeilen FROM transcript_segment WHERE call_id = $1";

const gespraech = (marker, at) => [
  { role: "agent", text: `Guten Tag, hier spricht ein KI-Assistent. ${marker}`, at },
  { role: "caller", text: `Ja, bitte? ${marker}`, at },
];

let srv;

before(async () => {
  const begonnen = isoVor(BEGONNEN_VOR_S);
  const jetzt = isoVor(BEENDET_VOR_S);
  const beendet = seedCall({
    id: BEENDET,
    status: "completed",
    startedAt: begonnen,
    answeredAt: begonnen,
    endedAt: jetzt,
    maxDurationS: 3600,
    transcript: gespraech(MARKER_BEENDET, begonnen),
  });
  const laeuft = seedCall({
    id: LAEUFT,
    status: "active",
    startedAt: begonnen,
    answeredAt: begonnen,
    maxDurationS: 3600,
    transcript: gespraech(MARKER_LAEUFT, begonnen),
  });
  srv = await starteHermesAufTestdatenbank({ seed: seedState({ calls: [beendet, laeuft] }) });
});

after(async () => {
  await srv?.stop();
});

async function holeJson(pfad) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`);
  assert.equal(antwort.status, HTTP_OK, `${pfad} antwortet mit ${antwort.status}`);
  return antwort.json();
}

async function werkzeug(name, argumente) {
  return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall(name, argumente)));
}

const texte = (transkript) => (transkript ?? []).map((zeile) => zeile.text);
const anrufIn = (calls, id) => calls.find((call) => call.id === id);

async function zeilenInDerDatenbank(id) {
  const { rows } = await srv.sql(ZEILEN_SQL, [id]);
  return rows[0].zeilen;
}

async function voraussetzungZeilenNochDa() {
  assert.equal(await zeilenInDerDatenbank(BEENDET), 2, "Voraussetzung: der beendete Anruf hat seine Zeilen noch in der Datenbank");
  assert.equal(await zeilenInDerDatenbank(LAEUFT), 2, "Voraussetzung: der laufende Anruf hat seine Zeilen in der Datenbank");
}

test("K5.1 GET /api/calls/:id: ein beendeter Anruf kommt ohne Gesprächsverlauf, obwohl seine Zeilen noch in der Datenbank liegen", async () => {
  await voraussetzungZeilenNochDa();
  const anruf = await holeJson(`/api/calls/${BEENDET}`);
  assert.equal(anruf.status, "completed");
  assert.deepEqual(anruf.transcript, [], "ein beendeter Anruf liefert keine Zeilen");
  assert.doesNotMatch(JSON.stringify(anruf), new RegExp(MARKER_BEENDET));
});

test("K5.2 GET /api/calls/:id: ein laufender Anruf liefert weiter seinen Verlauf", async () => {
  const anruf = await holeJson(`/api/calls/${LAEUFT}`);
  assert.equal(anruf.status, "active");
  assert.deepEqual(texte(anruf.transcript), texte(gespraech(MARKER_LAEUFT)));
});

test("K5.1 GET /api/state: der beendete Anruf ohne Verlauf, der laufende mit", async () => {
  await voraussetzungZeilenNochDa();
  const { calls } = await holeJson("/api/state");
  assert.deepEqual(anrufIn(calls, BEENDET).transcript, []);
  assert.deepEqual(texte(anrufIn(calls, LAEUFT).transcript), texte(gespraech(MARKER_LAEUFT)));
  assert.doesNotMatch(JSON.stringify(calls), new RegExp(MARKER_BEENDET));
});

test("K5.1 Datenexport GET /api/tenant-data/export: der beendete Anruf ohne Verlauf, der laufende mit", async () => {
  await voraussetzungZeilenNochDa();
  const daten = await holeJson("/api/tenant-data/export");
  assert.deepEqual(anrufIn(daten.calls, BEENDET).transcript, []);
  assert.deepEqual(texte(anrufIn(daten.calls, LAEUFT).transcript), texte(gespraech(MARKER_LAEUFT)));
  assert.doesNotMatch(JSON.stringify(daten), new RegExp(MARKER_BEENDET));
});

test("K5.1 get_call_result: für einen beendeten Anruf weder in content noch in structuredContent noch in _meta ein Gesprächsverlauf", async () => {
  await voraussetzungZeilenNochDa();
  const ergebnis = await werkzeug("get_call_result", { call_id: BEENDET, language: "de" });
  assert.equal(ergebnis.structuredContent?.call_id, BEENDET, `get_call_result antwortet für den Anruf: ${JSON.stringify(ergebnis)}`);
  assert.doesNotMatch(JSON.stringify(ergebnis), new RegExp(MARKER_BEENDET), "keine Zeile des Gesprächs, auch nicht im _meta");
  assert.equal(ergebnis._meta?.transcript, undefined, "das _meta trägt kein Feld transcript mehr");
});

test("K5.2 get_call_status: ein laufender Anruf liefert weiter last_transcript_lines", async () => {
  const status = await werkzeug("get_call_status", { call_id: LAEUFT, language: "de" });
  assert.deepEqual(
    texte(status.structuredContent?.last_transcript_lines),
    texte(gespraech(MARKER_LAEUFT)),
    `die Live-Anzeige bleibt: ${JSON.stringify(status)}`,
  );
});
