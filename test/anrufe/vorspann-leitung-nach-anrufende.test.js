import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAttrappe } from "./attrappen-server.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_SERVER_FEHLER = 500;
const WAHLFRIST_MS = 8_000;
const AUDIO_BYTES = 200_000;
const WAHL_PFAD = "/v2/calls";
const ZIEL_FRIST = "+4915112387831";
const ZIEL_AKTIV = "+4915112387832";
const BEGINN = "2026-01-05T10:00:00.000Z";
const ENDE = "2026-01-05T10:01:00.000Z";
const ENDZUSTAENDE = ["failed", "cancelled", "completed"];
const LEITUNG_MELDET_SICH = [
  { typ: "call.ringing", name: "klingelt" },
  { typ: "call.answered", name: "abgehoben" },
  { typ: "call.playback.ended", name: "wiedergabe_ende" },
];

const anruf = (name, extra = {}) =>
  seedCall({
    id: `call_8783_${name}`,
    provider: "telnyx",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    ...extra,
  });
const beendet = (name, extra = {}) => anruf(name, { status: "failed", failureReason: "network", startedAt: BEGINN, endedAt: ENDE, billedAt: ENDE, ...extra });

const JE_ENDZUSTAND = ENDZUSTAENDE.flatMap((status) =>
  LEITUNG_MELDET_SICH.map((meldung) => ({
    ...meldung,
    status,
    call: beendet(`${status}_${meldung.name}`, { status, failureReason: status === "failed" ? "network" : null }),
  })),
);
const EL_LEITUNG = beendet("el", { callControlId: "cc_8783_bekannter_angerufener" });
const DOPPELT = beendet("doppelt");
const SCHON_WEG = beendet("schon_weg");
const AUFLEGEN_SCHEITERT = beendet("auflegen_scheitert");
const NICHTS_ZU_TUN = beendet("nichts_zu_tun");
const AKTIV_OHNE_ZUSTAND = anruf("aktiv_ohne_zustand");

const umgebung = {};
const telnyx = { befehle: [], auflegenAntwort: null, wahlWartet: null };

const leseRumpf = async (anfrage) => {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  return Buffer.concat(teile).toString();
};

const json = (antwort, status, rumpf) => {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(JSON.stringify(rumpf));
};

async function beantworte(anfrage, antwort) {
  const rumpf = await leseRumpf(anfrage);
  if (anfrage.url.startsWith("/v1/text-to-speech/")) {
    antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if (anfrage.url.startsWith(WAHL_PFAD)) telnyx.befehle.push(anfrage.url);
  if (anfrage.url === WAHL_PFAD) {
    await telnyx.wahlWartet;
    return json(antwort, HTTP_OK, { data: { call_control_id: `cc_${JSON.parse(rumpf).command_id}` } });
  }
  if (anfrage.url.endsWith("/actions/hangup") && telnyx.auflegenAntwort) {
    const { status, code } = telnyx.auflegenAntwort;
    return json(antwort, status, { errors: [{ code, title: "Fehler" }] });
  }
  return json(antwort, HTTP_OK, { data: { result: "ok" } });
}

before(async () => {
  umgebung.attrappe = await starteAttrappe(beantworte);
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv("agent_8783"),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_8783",
    ELEVENLABS_API_KEY: "test-key-8783",
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_8783",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-8783",
    TELNYX_CONNECTION_ID: "conn_8783",
    TELNYX_ACCOUNT_SID: "acct_8783",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
  };
  const seed = seedState({
    tenants: [{ id: seedCall().tenantId, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }],
    calls: [...JE_ENDZUSTAND.map(({ call }) => call), EL_LEITUNG, DOPPELT, SCHON_WEG, AUFLEGEN_SCHEITERT, NICHTS_ZU_TUN, AKTIV_OHNE_ZUSTAND],
  });
  umgebung.srv = await starteHermesAufPglite({ env, seed });
});

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [umgebung.attrappe.ereignisse]);
const auflegen = (leitung) => `/v2/calls/${leitung}/actions/hangup`;
async function anrufMit(passt) {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find(passt);
}
const anrufIn = (id) => anrufMit((eintrag) => eintrag.id === id);
const auflegenFehlgeschlagen = (callId) => umgebung.srv.stdout.includes(`[el-vorspann] auflegen fehlgeschlagen call=${callId}:`);

async function abschluss(id) {
  const { status, failureReason, endedAt, billedAt } = await anrufIn(id);
  return { status, failureReason, endedAt, billedAt };
}

let ereignisZaehler = 0;
const neueKennung = () => `evt-8783-${(ereignisZaehler += 1)}`;

function sende(callId, typ, { leitung, id = neueKennung() }) {
  const payload = leitung ? { call_control_id: leitung } : {};
  const roh = JSON.stringify({ data: { id, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

function verarbeitet(callId) {
  const { stdout } = umgebung.srv;
  return stdout.split(`[vorspann] verarbeitet {"callId":"${callId}"`).length - 1;
}

async function melde(t, callId, { typ, ...ziel }) {
  const vorher = verarbeitet(callId);
  assert.equal((await sende(callId, typ, ziel)).status, HTTP_OK);
  await warteAuf(t, () => verarbeitet(callId) > vorher);
}

async function befehleWaehrend(lauf) {
  const vorher = telnyx.befehle.length;
  await lauf();
  return telnyx.befehle.slice(vorher);
}

const anrufStarten = (to) =>
  abrufMitFrist(
    `${umgebung.srv.localUrl}/api/calls`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
    },
    { wartezeitMs: WAHLFRIST_MS },
  );

test("8783: antwortet Telnyx erst nach der Wahlfrist und der Angerufene hebt dann ab, legt Hermes genau seine Leitung auf und der Anruf bleibt failed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const leitung = "cc_8783_nach_frist";
  let freigeben;
  telnyx.wahlWartet = new Promise((resolve) => (freigeben = resolve));
  try {
    assert.notEqual((await anrufStarten(ZIEL_FRIST)).status, HTTP_OK);
  } finally {
    telnyx.wahlWartet = null;
    freigeben();
  }
  const { id: callId } = await anrufMit((eintrag) => eintrag.to === ZIEL_FRIST);
  const vorher = await abschluss(callId);
  assert.equal(vorher.status, "failed");
  const befehle = await befehleWaehrend(() => melde(t, callId, { typ: "call.answered", leitung }));
  assert.deepEqual(befehle, [auflegen(leitung)], "nur Auflegen, keine Ansage und keine Wahl zu ElevenLabs");
  assert.deepEqual(await abschluss(callId), vorher);
});

for (const { typ, status, call } of JE_ENDZUSTAND) {
  test(`8783: meldet sich eine unbekannte Leitung mit ${typ} zu einem Anruf mit Status ${status}, wird genau sie aufgelegt und der Anruf bleibt unveraendert`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const leitung = `cc_unbekannt_${call.id}`;
    const vorher = await abschluss(call.id);
    assert.equal(vorher.status, status);
    const befehle = await befehleWaehrend(() => melde(t, call.id, { typ, leitung }));
    assert.deepEqual(befehle, [auflegen(leitung)]);
    assert.deepEqual(await abschluss(call.id), vorher);
  });
}

test("8783: nimmt ElevenLabs erst nach dem Ende des Anrufs ab, wird genau die ElevenLabs-Leitung aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const leitung = "cc_8783_el_spaet";
  const vorher = await abschluss(EL_LEITUNG.id);
  const befehle = await befehleWaehrend(() => melde(t, EL_LEITUNG.id, { typ: "call.answered", leitung }));
  assert.deepEqual(befehle, [auflegen(leitung)]);
  assert.deepEqual(await abschluss(EL_LEITUNG.id), vorher);
});

test("8783: stellt Telnyx dieselbe Meldung zu einem beendeten Anruf zweimal zu, wird die Leitung aufgelegt und der Anruf bleibt unveraendert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ziel = { leitung: "cc_8783_doppelt", id: neueKennung() };
  const vorher = await abschluss(DOPPELT.id);
  const befehle = await befehleWaehrend(async () => {
    await melde(t, DOPPELT.id, { typ: "call.answered", ...ziel });
    assert.equal((await sende(DOPPELT.id, "call.answered", ziel)).status, HTTP_OK);
  });
  assert.deepEqual([...new Set(befehle)], [auflegen(ziel.leitung)]);
  assert.deepEqual(await abschluss(DOPPELT.id), vorher);
});

test("8783: ist die Leitung eines beendeten Anrufs beim Auflegen schon weg (90018), steht kein Fehler im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const leitung = "cc_8783_schon_weg";
  const vorher = await abschluss(SCHON_WEG.id);
  telnyx.auflegenAntwort = { status: HTTP_NICHT_VERARBEITBAR, code: "90018" };
  try {
    const befehle = await befehleWaehrend(() => melde(t, SCHON_WEG.id, { typ: "call.answered", leitung }));
    assert.deepEqual(befehle, [auflegen(leitung)]);
  } finally {
    telnyx.auflegenAntwort = null;
  }
  assert.ok(!auflegenFehlgeschlagen(SCHON_WEG.id), umgebung.srv.stdout);
  assert.deepEqual(await abschluss(SCHON_WEG.id), vorher);
});

test("8783: scheitert das Auflegen der Leitung eines beendeten Anrufs, steht das im Log, der Anruf bleibt unveraendert und der Server laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const leitung = "cc_8783_auflegen_scheitert";
  const vorher = await abschluss(AUFLEGEN_SCHEITERT.id);
  telnyx.auflegenAntwort = { status: HTTP_SERVER_FEHLER, code: "99" };
  try {
    const befehle = await befehleWaehrend(() => melde(t, AUFLEGEN_SCHEITERT.id, { typ: "call.answered", leitung }));
    assert.deepEqual(befehle, [auflegen(leitung)]);
    await warteAuf(t, () => auflegenFehlgeschlagen(AUFLEGEN_SCHEITERT.id));
  } finally {
    telnyx.auflegenAntwort = null;
  }
  assert.deepEqual(await abschluss(AUFLEGEN_SCHEITERT.id), vorher);
  assert.equal((await abrufMitFrist(`${umgebung.srv.localUrl}/healthz`)).status, HTTP_OK);
});

for (const { fall, typ, leitung } of [
  { fall: "ein Aufgelegt", typ: "call.hangup", leitung: "cc_8783_aufgelegt" },
  { fall: "eine Meldung ohne Leitungskennung", typ: "call.answered" },
  { fall: "eine Kostenmeldung", typ: "call.cost", leitung: "cc_8783_kosten" },
  { fall: "eine Verbindungsmeldung", typ: "call.bridged", leitung: "cc_8783_verbunden" },
]) {
  test(`8783: ${fall} (${typ}) zu einem beendeten Anruf loest keinen Befehl an Telnyx aus`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const vorher = await abschluss(NICHTS_ZU_TUN.id);
    const befehle = await befehleWaehrend(() => melde(t, NICHTS_ZU_TUN.id, { typ, leitung }));
    assert.deepEqual(befehle, []);
    assert.deepEqual(await abschluss(NICHTS_ZU_TUN.id), vorher);
  });
}

async function fremdeLeitungMeldetSich(t, callId) {
  const befehle = await befehleWaehrend(async () => {
    for (const { typ } of LEITUNG_MELDET_SICH) await melde(t, callId, { typ, leitung: "cc_8783_fremd" });
  });
  assert.deepEqual(befehle, []);
  assert.equal((await anrufIn(callId)).status, "active");
}

test("8783: meldet sich eine fremde Leitung zu einem laufenden Anruf, wird nichts aufgelegt und der Anruf laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { callId } = await (await anrufStarten(ZIEL_AKTIV)).json();
  await fremdeLeitungMeldetSich(t, callId);
});

test("8783: meldet sich eine fremde Leitung zu einem laufenden Anruf ohne gespeicherten Aufbau, wird nichts aufgelegt und der Anruf laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  await fremdeLeitungMeldetSich(t, AKTIV_OHNE_ZUSTAND.id);
});
