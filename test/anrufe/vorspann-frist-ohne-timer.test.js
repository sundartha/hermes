import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { OWNER_TEST_FIRST_NAME, nowSeconds, seedCall, seedState, waitUntil } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { calleeVon, elVon, hebeAb, legeAnruf, makeTelnyxSigner, neueAnrufNummer, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const TENANT_ID = seedCall().tenantId;
const WARTE_FRIST_MS = 8_000;
const WIEDERGABE_FRIST_MS = 1733;
const EL_FRIST_MS = 2731;
const TAKT_MS = 200;
const ZEITGEBER = [
  "const echt = globalThis.setTimeout;",
  "globalThis.setTimeout = (fn, ms, ...rest) => {",
  `  if (ms === ${WIEDERGABE_FRIST_MS} || ms === ${EL_FRIST_MS}) console.log('vorspann-frist-timer ms=' + ms);`,
  "  return echt(fn, ms, ...rest);",
  "};",
].join("\n");

const umgebung = {};

beforeEach(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: "5928-4b" }),
    VORSPANN_WIEDERGABE_FRIST_MS: String(WIEDERGABE_FRIST_MS),
    EL_BRIDGE_START_DEADLINE_MS: String(EL_FRIST_MS),
    FRISTEN_TAKT_MS: String(TAKT_MS),
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(ZEITGEBER)}`,
  };
  const seed = seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] });
  umgebung.srv = await starteHermesAufPglite({ env, seed });
});

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
});

const ausgabe = () => umgebung.srv.stdout;
const pfade = () => umgebung.attrappe.pfade;
const anrufIn = async (callId) => {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find((eintrag) => eintrag.id === callId);
};
const aufgelegt = (bein) => pfade().filter((pfad) => pfad.includes(bein) && pfad.endsWith("/actions/hangup")).length;
const beideAufgelegt = (callId) => aufgelegt(calleeVon(callId)) === 1 && aufgelegt(elVon(callId)) === 1;

function sende(callId, typ, bein) {
  const roh = JSON.stringify({ data: { id: `evt-5928-4b-${typ}-${callId}`, event_type: typ, payload: { call_control_id: bein, status: "completed" } } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

test("5928-4b K7: ohne Wiedergabe-Ende legt der Fristen-Takt beide Beine auf und vermerkt vorspann_nicht_abgespielt, im Prozess laeuft kein Timer dafuer", async () => {
  const callId = await legeAnruf(umgebung.srv, neueAnrufNummer(10));
  await hebeAb(umgebung.srv, umgebung.signer, callId);
  await waitUntil(() => beideAufgelegt(callId), { timeoutMs: WARTE_FRIST_MS });

  const spaeter = await legeAnruf(umgebung.srv, neueAnrufNummer(14));
  await hebeAb(umgebung.srv, umgebung.signer, spaeter);
  await waitUntil(() => beideAufgelegt(spaeter), { timeoutMs: WARTE_FRIST_MS });

  assert.equal((await anrufIn(callId)).failureReason, "vorspann_nicht_abgespielt");
  assert.equal(ausgabe().includes("vorspann-frist-timer"), false);
  assert.equal(ausgabe().split(`rueckfall grund=vorspann_nicht_abgespielt call=${callId}`).length - 1, 1);
  assert.equal(ausgabe().includes(`rueckfall grund=el_frist call=${callId}`), false);
  assert.equal(beideAufgelegt(callId), true);
});

test("5928-4b K7: ohne EL-Annahme legt der Fristen-Takt beide Beine auf und vermerkt el_frist, im Prozess laeuft kein Timer dafuer", async () => {
  const callId = await legeAnruf(umgebung.srv, neueAnrufNummer(11));
  await hebeAb(umgebung.srv, umgebung.signer, callId);
  await sende(callId, "call.playback.ended", calleeVon(callId));
  await waitUntil(() => beideAufgelegt(callId), { timeoutMs: WARTE_FRIST_MS });

  assert.equal((await anrufIn(callId)).failureReason, "el_frist");
  assert.equal(ausgabe().includes("vorspann-frist-timer"), false);
  assert.equal(ausgabe().split(`rueckfall grund=el_frist call=${callId}`).length - 1, 1);
});

const elGewaehlt = (callId) => umgebung.attrappe.waehlbefehle.includes(`vorspann-${callId}-el`);

test("5928-4b K7: war der Anruf vor Ablauf der Frist schon beendet, legt die Frist nichts mehr auf und vermerkt nichts", async () => {
  const beendet = await legeAnruf(umgebung.srv, neueAnrufNummer(12));
  await hebeAb(umgebung.srv, umgebung.signer, beendet);
  await waitUntil(() => elGewaehlt(beendet), { timeoutMs: WARTE_FRIST_MS });
  const abbruch = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${beendet}/cancel`, { method: "POST" });
  assert.equal(abbruch.status, 200);
  await waitUntil(() => aufgelegt(calleeVon(beendet)) >= 1 && aufgelegt(elVon(beendet)) >= 1, { timeoutMs: WARTE_FRIST_MS });
  const vorher = [aufgelegt(calleeVon(beendet)), aufgelegt(elVon(beendet))];

  const spaeter = await legeAnruf(umgebung.srv, neueAnrufNummer(13));
  await hebeAb(umgebung.srv, umgebung.signer, spaeter);
  await waitUntil(() => beideAufgelegt(spaeter), { timeoutMs: WARTE_FRIST_MS });

  assert.deepEqual([aufgelegt(calleeVon(beendet)), aufgelegt(elVon(beendet))], vorher);
  assert.equal((await anrufIn(beendet)).status, "cancelled");
  assert.equal((await anrufIn(beendet)).failureReason ?? null, null);
});

const bruecken = (callId) => pfade().filter((pfad) => pfad.includes(calleeVon(callId)) && pfad.endsWith("/actions/bridge")).length;

test("5928-4b K7: ist die Bruecke vor Ablauf der Fristen geschlagen, legen die Fristen nichts auf und vermerken nichts", async () => {
  const verbunden = await legeAnruf(umgebung.srv, neueAnrufNummer(15));
  await hebeAb(umgebung.srv, umgebung.signer, verbunden);
  await waitUntil(() => elGewaehlt(verbunden), { timeoutMs: WARTE_FRIST_MS });
  await sende(verbunden, "call.playback.ended", calleeVon(verbunden));
  await sende(verbunden, "call.answered", elVon(verbunden));
  await waitUntil(() => bruecken(verbunden) === 1, { timeoutMs: WARTE_FRIST_MS });

  const spaeter = await legeAnruf(umgebung.srv, neueAnrufNummer(16));
  await hebeAb(umgebung.srv, umgebung.signer, spaeter);
  await waitUntil(() => beideAufgelegt(spaeter), { timeoutMs: WARTE_FRIST_MS });

  assert.equal(aufgelegt(calleeVon(verbunden)), 0);
  assert.equal(aufgelegt(elVon(verbunden)), 0);
  assert.equal((await anrufIn(verbunden)).status, "active");
  assert.equal((await anrufIn(verbunden)).failureReason ?? null, null);
});
