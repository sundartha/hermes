import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { PROVIDER_WEBHOOK_HARDCUT_MS } from "../../src/begriffe/turn-budget.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { EL_INBOUND_ACCESS_BOOT_ENV, OWNER_TEST_FIRST_NAME, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { calleeVon, elVon, makeTelnyxSigner, neueAnrufNummer, vorspannUmgebung } from "./el-bein-attrappe.js";
import { geschriebeneZeilen, protokolliereTranskript, transkriptGeschlossen } from "./transkript-protokoll.js";

const TENANT_ID = seedCall().tenantId;
const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_SERVER_FEHLER = 500;
const KENNUNG = "3603";
const GESPRAECHSZEILEN = CONVERSATION_DONE_WITH_ANALYSIS.transcript.length;
const EIGENE_ZUSAMMENFASSUNG = "Termin am Donnerstag vereinbart.";
const WIEDERHOLTES_AUFLEGEN_ERST_NACH_DEM_ZAEHLEN_MS = 60_000;
const BUCHUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";

const GESPRAECHE = "/v1/convai/conversations/";
const FERTIG = { status: HTTP_OK, body: CONVERSATION_DONE_WITH_ANALYSIS };
const NOCH_NICHT_FERTIG = { status: HTTP_OK, body: { conversation_id: "x", status: "processing" } };
const NICHT_SPEICHERBAR = { status: HTTP_OK, body: { ...CONVERSATION_DONE_WITH_ANALYSIS, transcript: [{ role: "agent", message: 5 }] } };
const ABRUF_SCHEITERT = { status: HTTP_SERVER_FEHLER, body: { detail: "voruebergehend" } };

const umgebung = {};
const anfragen = [];
const attrappeGeaendert = new EventEmitter();
const ergebnisJeAnruf = new Map();
const abrufHaengtJeAnruf = new Map();
const auflegenScheitert = new Set();
let nummer = 0;
let ereignisNummer = 0;

const auftragVon = (fall) => `Termin am Donnerstag vereinbaren, Vorgang NACHLAUF-${fall}-ENDE`;

function waehlAntwort(roh) {
  const befehl = JSON.parse(roh).command_id;
  const callId = befehl.replace(/^vorspann-/, "").replace(/-el$/, "");
  return { status: HTTP_OK, body: { data: { call_control_id: befehl.endsWith("-el") ? elVon(callId) : calleeVon(callId) } } };
}

async function antwortAuf(pfad, roh) {
  if (pfad === "/v2/calls") return waehlAntwort(roh);
  if (pfad.startsWith(GESPRAECHE)) {
    const callId = pfad.slice(`${GESPRAECHE}conv_${KENNUNG}_`.length);
    await abrufHaengtJeAnruf.get(callId);
    return ergebnisJeAnruf.get(callId) ?? FERTIG;
  }
  if (pfad.endsWith("/actions/hangup") && [...auflegenScheitert].some((callId) => pfad.includes(callId)))
    return { status: HTTP_SERVER_FEHLER, body: { errors: [{ code: "99", title: "Fehler" }] } };
  return { status: HTTP_OK, body: { data: { sid: `v3:ob-${KENNUNG}`, result: "ok" } } };
}

function bediene(req, res) {
  let roh = "";
  req.on("data", (teil) => (roh += teil));
  req.on("end", async () => {
    anfragen.push({ pfad: req.url, roh });
    attrappeGeaendert.emit("aenderung");
    if (req.url.startsWith("/v1/text-to-speech/")) {
      res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
      return res.end(Buffer.alloc(200_000, 1));
    }
    const { status, body } = await antwortAuf(req.url, roh);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
}

before(async () => {
  umgebung.attrappe = await starteAttrappe(bediene);
  umgebung.modell = await starteGelingendesZusammenfassungsModell(EIGENE_ZUSAMMENFASSUNG);
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: KENNUNG }),
    ELEVENLABS_RESULT_POLL_MS: "100",
    ANTHROPIC_BASE_URL: umgebung.modell.url,
    FRISTEN_TAKT_MS: "40",
    AUFLEGEN_ERNEUT_MS: String(WIEDERHOLTES_AUFLEGEN_ERST_NACH_DEM_ZAEHLEN_MS),
  };
  const seed = seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] });
  umgebung.srv = await starteHermesAufPglite({ env, seed });
  await protokolliereTranskript(umgebung.srv.sql);
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
  await umgebung.modell?.close();
}, GRENZE);

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [attrappeGeaendert]);
const anrufIn = async (callId) => {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find((eintrag) => eintrag.id === callId);
};
const abrufe = (callId) => anfragen.filter(({ pfad }) => pfad.startsWith(GESPRAECHE) && pfad.endsWith(callId)).length;
const befehle = (bein, aktion) => anfragen.filter(({ pfad }) => pfad === `/v2/calls/${bein}/actions/${aktion}`).length;
const modellHatBewertet = (fall) => umgebung.modell.hatGelesen(auftragVon(fall));

async function sende(callId, typ, { bein = calleeVon(callId), status, signal } = {}) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const roh = JSON.stringify({ data: { id: `evt-${KENNUNG}-${(ereignisNummer += 1)}`, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
    signal,
  });
  assert.equal(antwort.status, HTTP_OK, `Hermes nimmt ${typ} von Telnyx an`);
}

async function waehle(fall) {
  await umgebung.srv.sql("DELETE FROM leitungsplatz");
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      to: neueAnrufNummer(fall),
      objective: auftragVon(fall),
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
    }),
  });
  assert.equal(antwort.status, HTTP_OK, "Hermes nimmt den Anruf an");
  return (await antwort.json()).callId;
}

async function meldeGespraechsbeginn(callId) {
  const { from, streamToken } = await anrufIn(callId);
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify({
      agent_id: `agent_${KENNUNG}`,
      conversation_id: `conv_${KENNUNG}_${callId}`,
      called_number: from,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: streamToken },
    }),
  });
  assert.equal(antwort.status, HTTP_OK, await antwort.text());
}

async function anrufWaehrendDerAnsage(t) {
  const fall = (nummer += 1);
  const callId = await waehle(fall);
  await sende(callId, "call.answered");
  await warteAuf(t, async () => befehle(calleeVon(callId), "playback_start") === 1 && (await anrufIn(callId)).elCallControlId === elVon(callId));
  await meldeGespraechsbeginn(callId);
  return { fall, callId };
}

async function verbundenerAnruf(t) {
  const anruf = await anrufWaehrendDerAnsage(t);
  const { callId } = anruf;
  await sende(callId, "call.playback.ended", { status: "completed" });
  await sende(callId, "call.answered", { bein: elVon(callId) });
  await warteAuf(t, async () => Boolean((await anrufIn(callId)).bridgedAt));
  return { ...anruf, ansageZuEnde: true };
}

async function pruefeBeendetUndAbgerechnet(t, callId) {
  await warteAuf(t, async () => Boolean((await anrufIn(callId)).billedAt));
  assert.equal((await anrufIn(callId)).status, "completed");
}

async function pruefeErgebnisUndEineBuchung(t, { fall, callId, ansageZuEnde = false }) {
  await warteAuf(t, () => transkriptGeschlossen(umgebung.srv.sql, callId));
  await umgebung.srv.hintergrund.abwarten();
  const { status, summary, transcript } = await anrufIn(callId);
  assert.equal(status, "completed");
  assert.equal(summary, EIGENE_ZUSAMMENFASSUNG, "die Zusammenfassung stammt von Hermes, nicht die Kurzfassung von ElevenLabs");
  assert.ok(modellHatBewertet(fall), "Hermes hat das Gespräch selbst bewertet");
  const gespeichert = (await geschriebeneZeilen(umgebung.srv.sql, callId)).length;
  if (ansageZuEnde) assert.equal(gespeichert, GESPRAECHSZEILEN + 1, "die Ansage und alle Gesprächszeilen waren je einmal gespeichert");
  else assert.ok(gespeichert >= GESPRAECHSZEILEN, "alle Gesprächszeilen waren gespeichert");
  assert.deepEqual(transcript, [], "nach dem Abschluss ist das Transkript gelöscht");
  const { rows } = await umgebung.srv.sql(BUCHUNGEN_SQL, [callId]);
  assert.equal(rows[0].anzahl, 1, "der Anruf ist genau einmal abgerechnet");
}

for (const { wer, bein } of [
  { wer: "der Angerufene", bein: calleeVon },
  { wer: "ElevenLabs", bein: elVon },
]) {
  test(`Legt ${wer} auf, ist der Anruf sofort beendet und abgerechnet, und das Ergebnis folgt, sobald ElevenLabs fertig ist`, GRENZE, async (t) => {
    const anruf = await verbundenerAnruf(t);
    const { fall, callId } = anruf;
    ergebnisJeAnruf.set(callId, NOCH_NICHT_FERTIG);
    await sende(callId, "call.hangup", { bein: bein(callId) });
    await pruefeBeendetUndAbgerechnet(t, callId);
    await warteAuf(t, () => abrufe(callId) >= 2);
    assert.equal(modellHatBewertet(fall), false, "solange ElevenLabs das Gespräch nicht fertig meldet, bewertet Hermes nichts");
    assert.equal((await anrufIn(callId)).summary, null);

    ergebnisJeAnruf.set(callId, FERTIG);
    await pruefeErgebnisUndEineBuchung(t, anruf);
  });
}

test("Legt der Angerufene während der Ansage auf, ist der Anruf abgerechnet, und Hermes fasst das Gespräch selbst zusammen", GRENZE, async (t) => {
  const anruf = await anrufWaehrendDerAnsage(t);
  assert.equal((await anrufIn(anruf.callId)).bridgedAt ?? null, null);
  await sende(anruf.callId, "call.hangup");
  await pruefeBeendetUndAbgerechnet(t, anruf.callId);
  await pruefeErgebnisUndEineBuchung(t, anruf);
});

test("Melden beide Leitungen ihr Ende, holt Hermes das Ergebnis genau einmal und rechnet einmal ab", GRENZE, async (t) => {
  const anruf = await verbundenerAnruf(t);
  const { callId } = anruf;
  await sende(callId, "call.hangup");
  await pruefeErgebnisUndEineBuchung(t, anruf);
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  await pruefeErgebnisUndEineBuchung(t, anruf);
  assert.equal(abrufe(callId), 1);
});

for (const { fall: name, beginne, ergebnis } of [
  { fall: "Lässt sich das Ergebnis nach einem Ende während der Ansage nicht speichern", beginne: anrufWaehrendDerAnsage, ergebnis: NICHT_SPEICHERBAR },
  { fall: "Lässt sich das Ergebnis nach einem verbundenen Gespräch nicht speichern", beginne: verbundenerAnruf, ergebnis: NICHT_SPEICHERBAR },
  { fall: "Scheitert der Abruf des Ergebnisses bei ElevenLabs", beginne: verbundenerAnruf, ergebnis: ABRUF_SCHEITERT },
]) {
  test(`${name}, ist der Anruf trotzdem beendet und abgerechnet, und Hermes holt das Ergebnis später nach`, GRENZE, async (t) => {
    const anruf = await beginne(t);
    const { callId } = anruf;
    ergebnisJeAnruf.set(callId, ergebnis);
    await sende(callId, "call.hangup");
    await pruefeBeendetUndAbgerechnet(t, callId);
    await warteAuf(t, () => abrufe(callId) >= 2);
    assert.equal((await anrufIn(callId)).summary, null);

    ergebnisJeAnruf.set(callId, FERTIG);
    await pruefeErgebnisUndEineBuchung(t, anruf);
  });
}

test("Hängt der Abruf des Ergebnisses, antwortet Hermes Telnyx innerhalb der Frist, legt die andere Leitung genau einmal auf und rechnet ab", GRENZE, async (t) => {
  const anruf = await verbundenerAnruf(t);
  const { callId } = anruf;
  let freigeben;
  abrufHaengtJeAnruf.set(callId, new Promise((fertig) => (freigeben = fertig)));
  try {
    await sende(callId, "call.hangup", { signal: AbortSignal.timeout(PROVIDER_WEBHOOK_HARDCUT_MS) });
    await warteAuf(t, () => befehle(elVon(callId), "hangup") >= 1 && abrufe(callId) >= 1);
    await pruefeBeendetUndAbgerechnet(t, callId);
    assert.equal((await anrufIn(callId)).summary, null, "abgerechnet wird, während der Abruf noch hängt");
  } finally {
    freigeben();
  }
  await pruefeErgebnisUndEineBuchung(t, anruf);
  assert.equal(befehle(elVon(callId), "hangup"), 1);
  assert.equal(befehle(calleeVon(callId), "hangup"), 0, "die schon beendete Leitung wird nicht aufgelegt");
});

test("Scheitert das Auflegen der anderen Leitung bei Telnyx, wird der Anruf trotzdem beendet, ausgewertet und abgerechnet", GRENZE, async (t) => {
  const anruf = await verbundenerAnruf(t);
  const { callId } = anruf;
  auflegenScheitert.add(callId);
  await sende(callId, "call.hangup");
  await pruefeBeendetUndAbgerechnet(t, callId);
  await pruefeErgebnisUndEineBuchung(t, anruf);
  assert.equal(befehle(elVon(callId), "hangup"), 1);
});
