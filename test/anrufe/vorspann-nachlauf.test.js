import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { PROVIDER_WEBHOOK_HARDCUT_MS } from "../../src/begriffe/turn-budget.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, OWNER_TEST_FIRST_NAME, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, elVon, makeTelnyxSigner, neueAnrufNummer, vorspannUmgebung } from "./el-bein-attrappe.js";
import { geschriebeneZeilen, protokolliereTranskript, transkriptGeschlossen } from "./transkript-protokoll.js";
import { ERSTER_ABRUF_NACH_MS, LETZTER_ABRUF_NACH_MS, SEKUNDE_MS } from "./welt-nach-auflegen.js";

const TENANT_ID = seedCall().tenantId;
const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_SERVER_FEHLER = 500;
const KENNUNG = "3603";
const GESPRAECHSZEILEN = CONVERSATION_DONE_WITH_ANALYSIS.transcript.length;
const EIGENE_ZUSAMMENFASSUNG = "Der Anrufer hat den Termin am Donnerstag bestaetigt.";
const WIEDERHOLTES_AUFLEGEN_ERST_NACH_DEM_ZAEHLEN_MS = 60_000;
const VOM_ERSTEN_ZUM_LETZTEN_ABRUF_MS = LETZTER_ABRUF_NACH_MS - ERSTER_ABRUF_NACH_MS;
const BUCHUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";

const FERTIG = { status: HTTP_OK, inhalt: JSON.stringify(CONVERSATION_DONE_WITH_ANALYSIS) };
const NOCH_NICHT_FERTIG = { status: HTTP_OK, inhalt: JSON.stringify({ conversation_id: "x", status: "processing" }) };
const NICHT_SPEICHERBAR = { status: HTTP_OK, inhalt: JSON.stringify({ ...CONVERSATION_DONE_WITH_ANALYSIS, transcript: [{ role: "agent", message: 5 }] }) };
const ABRUF_SCHEITERT = { status: HTTP_SERVER_FEHLER, inhalt: JSON.stringify({ detail: "voruebergehend" }) };
const ABRUF_HAENGT = { ausbleibt: true };
const AUFLEGEN_SCHEITERT = { status: HTTP_SERVER_FEHLER, inhalt: JSON.stringify({ errors: [{ code: "99", title: "Fehler" }] }) };
const BEWERTUNG = { methode: "POST", pfad: "/v1/messages" };

const umgebung = { jetztMs: nowSeconds() * SEKUNDE_MS };
const nachbau = await starteNachbau({ after });
let nummer = 0;
let ereignisNummer = 0;

const auftragVon = (fall) => `Termin am Donnerstag vereinbaren, Vorgang NACHLAUF-${fall}-ENDE`;
const ergebnisAbruf = (callId) => ({ methode: "GET", pfad: `/v1/convai/conversations/conv_${KENNUNG}_${callId}` });
const leitungsBefehl = (bein, aktion) => ({ methode: "POST", pfad: `/v2/calls/${bein}/actions/${aktion}` });
const bestelleImmer = (weg, antwort) => nachbau.bestelle({ ...weg, ...antwort, anzahl: "alle" });

async function bestelleErgebnisErstDannFertig(callId, erst) {
  const vorlaeufig = await bestelleImmer(ergebnisAbruf(callId), erst);
  await bestelleImmer(ergebnisAbruf(callId), FERTIG);
  return vorlaeufig;
}

before(async () => {
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...vorspannUmgebung({ attrappe: nachbau, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: KENNUNG }),
    ELEVENLABS_API_KEY: nachbau.umgebungFuerHermes.ELEVENLABS_API_KEY,
    TELNYX_API_KEY: nachbau.umgebungFuerHermes.TELNYX_API_KEY,
    ANTHROPIC_BASE_URL: nachbau.url,
    ELEVENLABS_RESULT_POLL_MS: "100",
    FRISTEN_TAKT_MS: "40",
    AUFLEGEN_ERNEUT_MS: String(WIEDERHOLTES_AUFLEGEN_ERST_NACH_DEM_ZAEHLEN_MS),
  };
  const seed = seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] });
  umgebung.srv = await starteHermesAufTestdatenbank({ env, seed });
  await vergehen(0);
  await protokolliereTranskript(umgebung.srv.sql);
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
}, GRENZE);

async function vergehen(ms) {
  umgebung.jetztMs += ms;
  await umgebung.srv.uhr.stellen(new Date(umgebung.jetztMs).toISOString());
}

async function ersterAbrufOhneErgebnis(t, callId) {
  await vergehen(ERSTER_ABRUF_NACH_MS);
  await nachbau.warteAufAnfragen(t, ergebnisAbruf(callId));
  await umgebung.srv.hintergrund.abwarten();
}

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung);
const anrufIn = async (callId) => {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find((eintrag) => eintrag.id === callId);
};
const abrufe = async (callId) => (await nachbau.anfragen(ergebnisAbruf(callId))).length;
const befehle = async (bein, aktion) => (await nachbau.anfragen(leitungsBefehl(bein, aktion))).length;
const modellHatBewertet = async (fall) => (await nachbau.anfragen(BEWERTUNG)).some(({ inhalt }) => inhalt.includes(auftragVon(fall)));

async function sende(callId, typ, { bein = calleeVon(callId), status, signal } = {}) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const roh = JSON.stringify({ data: { id: `evt-${KENNUNG}-${(ereignisNummer += 1)}`, event_type: typ, payload } });
  const zeit = String(Math.floor(umgebung.jetztMs / SEKUNDE_MS));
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
  await nachbau.warteAufAnfragen(t, leitungsBefehl(calleeVon(callId), "playback_start"));
  await warteAuf(t, async () => (await anrufIn(callId)).elCallControlId === elVon(callId));
  await meldeGespraechsbeginn(callId);
  await vergehen(SEKUNDE_MS);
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
  assert.ok(await modellHatBewertet(fall), "Hermes hat das Gespräch selbst bewertet");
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
    const nochNichtFertig = await bestelleErgebnisErstDannFertig(callId, NOCH_NICHT_FERTIG);
    await sende(callId, "call.hangup", { bein: bein(callId) });
    await pruefeBeendetUndAbgerechnet(t, callId);
    await ersterAbrufOhneErgebnis(t, callId);
    assert.equal(await modellHatBewertet(fall), false, "solange ElevenLabs das Gespräch nicht fertig meldet, bewertet Hermes nichts");
    assert.equal((await anrufIn(callId)).summary, null);

    await nachbau.nimmZurueck(nochNichtFertig);
    await vergehen(VOM_ERSTEN_ZUM_LETZTEN_ABRUF_MS);
    await pruefeErgebnisUndEineBuchung(t, anruf);
  });
}

test("Legt der Angerufene während der Ansage auf, ist der Anruf abgerechnet, und Hermes fasst das Gespräch selbst zusammen", GRENZE, async (t) => {
  const anruf = await anrufWaehrendDerAnsage(t);
  assert.equal((await anrufIn(anruf.callId)).bridgedAt ?? null, null);
  await bestelleImmer(ergebnisAbruf(anruf.callId), FERTIG);
  await sende(anruf.callId, "call.hangup");
  await pruefeBeendetUndAbgerechnet(t, anruf.callId);
  await vergehen(ERSTER_ABRUF_NACH_MS);
  await pruefeErgebnisUndEineBuchung(t, anruf);
});

test("Melden beide Leitungen ihr Ende, holt Hermes das Ergebnis genau einmal und rechnet einmal ab", GRENZE, async (t) => {
  const anruf = await verbundenerAnruf(t);
  const { callId } = anruf;
  await bestelleImmer(ergebnisAbruf(callId), FERTIG);
  await sende(callId, "call.hangup");
  await vergehen(ERSTER_ABRUF_NACH_MS);
  await pruefeErgebnisUndEineBuchung(t, anruf);
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  await pruefeErgebnisUndEineBuchung(t, anruf);
  assert.equal(await abrufe(callId), 1);
});

for (const { fall: name, beginne, ergebnis } of [
  { fall: "Lässt sich das Ergebnis nach einem Ende während der Ansage nicht speichern", beginne: anrufWaehrendDerAnsage, ergebnis: NICHT_SPEICHERBAR },
  { fall: "Lässt sich das Ergebnis nach einem verbundenen Gespräch nicht speichern", beginne: verbundenerAnruf, ergebnis: NICHT_SPEICHERBAR },
  { fall: "Scheitert der Abruf des Ergebnisses bei ElevenLabs", beginne: verbundenerAnruf, ergebnis: ABRUF_SCHEITERT },
]) {
  test(`${name}, ist der Anruf trotzdem beendet und abgerechnet, und Hermes holt das Ergebnis später nach`, GRENZE, async (t) => {
    const anruf = await beginne(t);
    const { callId } = anruf;
    const gescheitert = await bestelleErgebnisErstDannFertig(callId, ergebnis);
    await sende(callId, "call.hangup");
    await pruefeBeendetUndAbgerechnet(t, callId);
    await ersterAbrufOhneErgebnis(t, callId);
    assert.equal((await anrufIn(callId)).summary, null);

    await nachbau.nimmZurueck(gescheitert);
    await vergehen(VOM_ERSTEN_ZUM_LETZTEN_ABRUF_MS);
    await pruefeErgebnisUndEineBuchung(t, anruf);
  });
}

test("Hängt der Abruf des Ergebnisses, antwortet Hermes Telnyx innerhalb der Frist, legt die andere Leitung genau einmal auf und rechnet ab", GRENZE, async (t) => {
  const anruf = await verbundenerAnruf(t);
  const { callId } = anruf;
  const haengt = await bestelleErgebnisErstDannFertig(callId, ABRUF_HAENGT);
  try {
    await sende(callId, "call.hangup", { signal: AbortSignal.timeout(PROVIDER_WEBHOOK_HARDCUT_MS) });
    await nachbau.warteAufAnfragen(t, leitungsBefehl(elVon(callId), "hangup"));
    await vergehen(ERSTER_ABRUF_NACH_MS);
    await nachbau.warteAufAnfragen(t, ergebnisAbruf(callId));
    await pruefeBeendetUndAbgerechnet(t, callId);
    assert.equal((await anrufIn(callId)).summary, null, "abgerechnet wird, während der Abruf noch hängt");
  } finally {
    await nachbau.nimmZurueck(haengt);
  }
  await umgebung.srv.hintergrund.abwarten();
  await vergehen(VOM_ERSTEN_ZUM_LETZTEN_ABRUF_MS);
  await pruefeErgebnisUndEineBuchung(t, anruf);
  assert.equal(await befehle(elVon(callId), "hangup"), 1);
  assert.equal(await befehle(calleeVon(callId), "hangup"), 0, "die schon beendete Leitung wird nicht aufgelegt");
});

test("Scheitert das Auflegen der anderen Leitung bei Telnyx, wird der Anruf trotzdem beendet, ausgewertet und abgerechnet", GRENZE, async (t) => {
  const anruf = await verbundenerAnruf(t);
  const { callId } = anruf;
  await bestelleImmer(leitungsBefehl(elVon(callId), "hangup"), AUFLEGEN_SCHEITERT);
  await bestelleImmer(ergebnisAbruf(callId), FERTIG);
  await sende(callId, "call.hangup");
  await pruefeBeendetUndAbgerechnet(t, callId);
  await vergehen(ERSTER_ABRUF_NACH_MS);
  await pruefeErgebnisUndEineBuchung(t, anruf);
  assert.equal(await befehle(elVon(callId), "hangup"), 1);
});
