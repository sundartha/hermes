import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, before, test } from "node:test";

import { OWNER_TEST_FIRST_NAME, nowSeconds, seedCall, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, elVon, legeAnruf, makeTelnyxSigner, neueAnrufNummer, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const TENANT_ID = seedCall().tenantId;
const GRENZE = { timeout: 120_000 };
const MS_JE_S = 1000;
const WIEDERGABE_FRIST_MS = 1733;
const EL_FRIST_MS = 2731;
const TAKT_MS = 200;
const WIEDERHOLTES_AUFLEGEN_ERST_NACH_DEM_ZAEHLEN_MS = 60_000;
const FRIST_ZEILEN = "SELECT 1 FROM anruf_frist WHERE call_id = $1 AND art IN ('wiedergabe', 'elBein')";
const ANSAGE_BEENDET = "SELECT 1 FROM vorspann_zustand WHERE call_id = $1 AND stand->'WIEDERGABE' IS NOT NULL";

const umgebung = {};
const attrappeGeaendert = new EventEmitter();
let testUhrMs = nowSeconds() * MS_JE_S;
let nummer = 0;

const meldendesAnhaengen = (liste) => (...eintraege) => {
  const laenge = Array.prototype.push.apply(liste, eintraege);
  attrappeGeaendert.emit("aenderung");
  return laenge;
};

before(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.attrappe.pfade.push = meldendesAnhaengen(umgebung.attrappe.pfade);
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: "5928-4b" }),
    VORSPANN_WIEDERGABE_FRIST_MS: String(WIEDERGABE_FRIST_MS),
    EL_BRIDGE_START_DEADLINE_MS: String(EL_FRIST_MS),
    FRISTEN_TAKT_MS: String(TAKT_MS),
    AUFLEGEN_ERNEUT_MS: String(WIEDERHOLTES_AUFLEGEN_ERST_NACH_DEM_ZAEHLEN_MS),
  };
  const seed = seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] });
  umgebung.srv = await starteHermesAufTestdatenbank({ env, seed });
  await umgebung.srv.uhr.stellen(new Date(testUhrMs).toISOString());
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
}, GRENZE);

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [attrappeGeaendert]);
const pfade = () => umgebung.attrappe.pfade;
const anrufIn = async (callId) => {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find((eintrag) => eintrag.id === callId);
};
const auflegungen = (callId) =>
  [calleeVon(callId), elVon(callId)].map((bein) => pfade().filter((pfad) => pfad.includes(bein) && pfad.endsWith("/actions/hangup")).length);
const beideAufgelegt = (callId) => auflegungen(callId).every((anzahl) => anzahl >= 1);
const bruecken = (callId) => pfade().filter((pfad) => pfad.includes(calleeVon(callId)) && pfad.endsWith("/actions/bridge")).length;
const offeneFristen = async (callId) => {
  const { rows } = await umgebung.srv.sql(FRIST_ZEILEN, [callId]);
  return rows.length;
};
const gibLeitungenFruehererAnrufeFrei = () => umgebung.srv.sql("DELETE FROM leitungsplatz");
const ansageBeendet = async (callId) => {
  const { rows } = await umgebung.srv.sql(ANSAGE_BEENDET, [callId]);
  return rows.length === 1;
};

async function stelleVor(ms) {
  await uhrVorstellen(umgebung.srv, ms);
  testUhrMs += ms;
}

async function sende(callId, typ, bein) {
  const roh = JSON.stringify({ data: { id: `evt-5928-4b-${typ}-${bein}`, event_type: typ, payload: { call_control_id: bein, status: "completed" } } });
  const zeit = String(Math.floor(testUhrMs / MS_JE_S));
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
  assert.equal(antwort.status, 200, `Hermes nimmt ${typ} von Telnyx an`);
}

async function abgehobenerAnruf(t) {
  await gibLeitungenFruehererAnrufeFrei();
  const callId = await legeAnruf(umgebung.srv, neueAnrufNummer((nummer += 1)));
  await sende(callId, "call.answered", calleeVon(callId));
  await warteAuf(t, async () => (await offeneFristen(callId)) === 2 && (await anrufIn(callId)).elCallControlId === elVon(callId));
  return callId;
}

async function anrufNachDerAnsage(t) {
  const callId = await abgehobenerAnruf(t);
  await sende(callId, "call.playback.ended", calleeVon(callId));
  await warteAuf(t, () => ansageBeendet(callId));
  return callId;
}

async function lasseBeideFristenVerstreichen(t, callId) {
  await stelleVor(EL_FRIST_MS);
  await warteAuf(t, async () => (await offeneFristen(callId)) === 0);
}

async function pruefeAblaufAufDieMillisekunde(t, { beginne, fristMs, grund }) {
  const eineMillisekundeFrueher = await beginne(t);
  await stelleVor(1);
  const callId = await beginne(t);

  await stelleVor(fristMs - 1);
  await warteAuf(t, async () => beideAufgelegt(eineMillisekundeFrueher) && (await anrufIn(eineMillisekundeFrueher)).failureReason === grund);
  assert.deepEqual(auflegungen(callId), [0, 0], "1 ms vor Ablauf der Frist ist noch keine Leitung aufgelegt");
  assert.equal((await anrufIn(callId)).failureReason ?? null, null, "1 ms vor Ablauf der Frist ist kein Fehlergrund vermerkt");

  await stelleVor(1);
  await warteAuf(t, async () => beideAufgelegt(callId) && (await anrufIn(callId)).failureReason === grund);

  await lasseBeideFristenVerstreichen(t, callId);
  assert.deepEqual(auflegungen(callId), [1, 1], "Telnyx bekommt je Leitung genau ein Auflegen");
  assert.equal((await anrufIn(callId)).failureReason, grund, "der Fehlergrund bleibt der zuerst vermerkte");
}

test("5928-4b K7: meldet Telnyx kein Ende der Ansage, legt Hermes mit Ablauf der Wiedergabefrist beide Leitungen auf und nennt vorspann_nicht_abgespielt", GRENZE, (t) =>
  pruefeAblaufAufDieMillisekunde(t, { beginne: abgehobenerAnruf, fristMs: WIEDERGABE_FRIST_MS, grund: "vorspann_nicht_abgespielt" }));

test("5928-4b K7: nimmt ElevenLabs nicht ab, legt Hermes mit Ablauf der Annahmefrist beide Leitungen auf und nennt el_frist", GRENZE, (t) =>
  pruefeAblaufAufDieMillisekunde(t, { beginne: anrufNachDerAnsage, fristMs: EL_FRIST_MS, grund: "el_frist" }));

test("5928-4b K7: war der Anruf vor Ablauf der Frist schon abgebrochen, legt die Frist nichts mehr auf und vermerkt nichts", GRENZE, async (t) => {
  const callId = await abgehobenerAnruf(t);
  const abbruch = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
  assert.equal(abbruch.status, 200);
  await warteAuf(t, () => beideAufgelegt(callId));
  const vorher = auflegungen(callId);

  await lasseBeideFristenVerstreichen(t, callId);

  assert.deepEqual(auflegungen(callId), vorher, "der Ablauf der Fristen legt nichts zusätzlich auf");
  const { status, failureReason } = await anrufIn(callId);
  assert.equal(status, "cancelled");
  assert.equal(failureReason ?? null, null);
});

test("5928-4b K7: ist der Anruf vor Ablauf der Fristen verbunden, legen die Fristen nichts auf und vermerken nichts", GRENZE, async (t) => {
  const callId = await anrufNachDerAnsage(t);
  await sende(callId, "call.answered", elVon(callId));
  await warteAuf(t, async () => bruecken(callId) === 1 && Boolean((await anrufIn(callId)).bridgedAt));

  await lasseBeideFristenVerstreichen(t, callId);

  assert.deepEqual(auflegungen(callId), [0, 0], "das laufende Gespräch wird nicht aufgelegt");
  const { status, failureReason } = await anrufIn(callId);
  assert.equal(status, "active");
  assert.equal(failureReason ?? null, null);
});
