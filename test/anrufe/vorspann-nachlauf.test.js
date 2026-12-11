import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";

import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/routes/webhooks-elevenlabs-init.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState, warteAufEreignis } from "../helpers.js";
import { starteHermesAufPglite, waitForStoreStatePg } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";

const TENANT_ID = seedCall().tenantId;
const HTTP_OK = 200;
const WARTE_FRIST_MS = 30_000;
const NACHLAUF_OHNE_ERGEBNIS_FRIST_MS = 30_000;
const EINMAL = 1;
const AGENT_ID = "agent_3603";
const APP_ID = "cc_app_3603";
const PUBLIC_URL = "https://agent.test";
const FERTIG = "completed";
const EIGENE_NUMMER = "+491713920012";
const GESPRAECHSZEILEN = CONVERSATION_DONE_WITH_ANALYSIS.transcript.length;
const MIT_VORSPANN_ZEILE = GESPRAECHSZEILEN + EINMAL;

const warteAuf = (bedingung) => warteAufEreignis([umgebung.srv.ereignisse, umgebung.attrappe.ereignisse], bedingung, { timeoutMs: WARTE_FRIST_MS });
const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const calleeVon = (callId) => `cc_callee_${callId}`;
const elVon = (callId) => `cc_el_${callId}`;
const aktionen = (attrappe, bein, aktion) => attrappe.anfragen.filter((anfrage) => anfrage.path === `/v2/calls/${bein}/actions/${aktion}`);

function beantworte({ req, res }, anfrage, steuerung) {
  if (req.url.startsWith("/v1/text-to-speech/")) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(200_000, 1));
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  if (req.url.startsWith("/v1/convai/conversations/")) {
    return res.end(JSON.stringify(steuerung.antwort[steuerung.ergebnis]));
  }
  if (req.url === "/v2/calls") {
    const kennung = koerper(anfrage).command_id.replace(/^vorspann-/, "").replace(/-el$/, "");
    return res.end(JSON.stringify({ data: { call_control_id: istEl(anfrage) ? elVon(kennung) : calleeVon(kennung) } }));
  }
  res.end(JSON.stringify({ data: { sid: "v3:ob-3603", result: "ok" } }));
}

async function starteAttrappe() {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  const steuerung = {
    ergebnis: "fertig",
    antwort: {
      fertig: CONVERSATION_DONE_WITH_ANALYSIS,
      offen: { conversation_id: "x", status: "processing" },
      kaputt: { ...CONVERSATION_DONE_WITH_ANALYSIS, transcript: [{ role: "agent", message: 5 }] },
    },
  };
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      const anfrage = { method: req.method, path: req.url, roh };
      anfragen.push(anfrage);
      ereignisse.emit("aenderung");
      beantworte({ req, res }, anfrage, steuerung);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    anfragen,
    ereignisse,
    steuerung,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const umgebung = {};

beforeEach(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv(AGENT_ID),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: APP_ID,
    ELEVENLABS_API_KEY: "test-key-3603",
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3603",
    ELEVENLABS_RESULT_POLL_MS: "100",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-3603",
    TELNYX_CONNECTION_ID: "conn_3603",
    TELNYX_ACCOUNT_SID: "acct_3603",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL,
    DIAGNOSTIC_RETENTION_DAYS: "7",
  };
  const seed = seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME, privateNumber: EIGENE_NUMMER }] });
  umgebung.srv = await starteHermesAufPglite({ env, seed });
});

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
});

let zaehler = 0;
const anrufIn = (stand, id) => stand.calls.find((eintrag) => eintrag.id === id);
const aktuellerAnruf = async (id) => anrufIn(await umgebung.srv.leseSpeicher(), id);
const anbieterAnfragen = () => umgebung.attrappe.anfragen;
const elAnrufe = () => anbieterAnfragen().filter((anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage));
const abrufe = () => anbieterAnfragen().filter((anfrage) => anfrage.path.startsWith("/v1/convai/conversations/"));

function sende(callId, typ, { bein = calleeVon(callId), status } = {}) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const roh = JSON.stringify({ data: { id: `evt-3603-${(zaehler += EINMAL)}`, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

async function binde(callId) {
  const call = await aktuellerAnruf(callId);
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify({
      agent_id: AGENT_ID,
      conversation_id: `conv_3603_${callId}`,
      called_number: call.from,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken },
    }),
  });
  assert.equal(antwort.status, HTTP_OK, await antwort.text());
}

async function gebundenerAnruf() {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      to: EIGENE_NUMMER,
      objective: "Termin am Donnerstag vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
      diagnostic: true,
    }),
  });
  const { callId } = await antwort.json();
  await sende(callId, "call.answered");
  await warteAuf(() => aktionen(umgebung.attrappe, calleeVon(callId), "playback_start").length === EINMAL);
  await warteAuf(() => elAnrufe().length > 0);
  await binde(callId);
  return callId;
}

async function gebrueckterAnruf() {
  const callId = await gebundenerAnruf();
  await sende(callId, "call.playback.ended", { status: FERTIG });
  await sende(callId, "call.answered", { bein: elVon(callId) });
  await waitForStoreStatePg(umgebung.srv, (stand) => anrufIn(stand, callId).bridgedAt, WARTE_FRIST_MS);
  return callId;
}

async function pruefeNachlauf(callId) {
  const call = await aktuellerAnruf(callId);
  assert.equal(call.status, "completed");
  assert.equal(call.transcript.length, MIT_VORSPANN_ZEILE);
  assert.equal(call.summary, CONVERSATION_DONE_WITH_ANALYSIS.analysis.transcript_summary);
}

async function wartenAufAbrechnung(callId) {
  await waitForStoreStatePg(umgebung.srv, (stand) => anrufIn(stand, callId).billedAt, WARTE_FRIST_MS);
  assert.equal((await aktuellerAnruf(callId)).transcript.length, MIT_VORSPANN_ZEILE);
}

test("3603-K1/K3: Angerufener legt nach der Bruecke auf -> Gespraechszeilen und Zusammenfassung stehen, bevor abgerechnet wird", async () => {
  const callId = await gebrueckterAnruf();
  await sende(callId, "call.hangup");
  await wartenAufAbrechnung(callId);
  await pruefeNachlauf(callId);
});

test("3603-K2: EL-Bein legt zuerst auf -> Gespraechszeilen und Zusammenfassung stehen, Anruf completed", async () => {
  const callId = await gebrueckterAnruf();
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  await wartenAufAbrechnung(callId);
  await pruefeNachlauf(callId);
});

test("3603-K4: Ergebnis beim Anbieter nicht abrufbar -> trotzdem abgerechnet, Logzeile nennt den Anruf", async () => {
  umgebung.attrappe.steuerung.ergebnis = "offen";
  try {
    const callId = await gebrueckterAnruf();
    await sende(callId, "call.hangup");
    const logzeile = `[el-inbound] Ergebnis beim Beenden nicht abrufbar (call=${callId})`;
    await warteAufEreignis([umgebung.srv.ereignisse], () => umgebung.srv.stdout.includes(logzeile), { timeoutMs: NACHLAUF_OHNE_ERGEBNIS_FRIST_MS });
    await waitForStoreStatePg(umgebung.srv, (stand) => anrufIn(stand, callId).billedAt, NACHLAUF_OHNE_ERGEBNIS_FRIST_MS);
    assert.equal((await aktuellerAnruf(callId)).status, "completed");
  } finally {
    umgebung.attrappe.steuerung.ergebnis = "fertig";
  }
});

test("3603-K5: Angerufener legt waehrend des Vorspanns auf -> trotzdem abgerechnet", async () => {
  const callId = await gebundenerAnruf();
  await sende(callId, "call.hangup");
  await waitForStoreStatePg(umgebung.srv, (stand) => anrufIn(stand, callId).billedAt, WARTE_FRIST_MS);
  assert.equal((await aktuellerAnruf(callId)).status, "completed");
});

test("5137: Ende vor Bruecke mit ID speichert die Zeilen", async () => {
  const callId = await gebundenerAnruf();
  assert.equal((await aktuellerAnruf(callId)).bridgedAt ?? null, null);
  await sende(callId, "call.hangup");
  await waitForStoreStatePg(umgebung.srv, (stand) => anrufIn(stand, callId).billedAt, WARTE_FRIST_MS);
  await waitForStoreStatePg(umgebung.srv, (stand) => anrufIn(stand, callId).transcript?.length === GESPRAECHSZEILEN && anrufIn(stand, callId).summary, WARTE_FRIST_MS);
  assert.equal((await aktuellerAnruf(callId)).transcript.length, GESPRAECHSZEILEN);
  assert.equal((await aktuellerAnruf(callId)).summary, CONVERSATION_DONE_WITH_ANALYSIS.analysis.transcript_summary);
});

test("5137: Ende nach der Bruecke ruft das Ergebnis genau einmal ab", async () => {
  const callId = await gebrueckterAnruf();
  await sende(callId, "call.hangup");
  await wartenAufAbrechnung(callId);
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  assert.equal(abrufe().length, EINMAL);
});

test("5137: Ergebnis nach Ende vor der Bruecke nicht speicherbar -> Logzeile nennt den Anruf, trotzdem abgerechnet", async () => {
  umgebung.attrappe.steuerung.ergebnis = "kaputt";
  try {
    const callId = await gebundenerAnruf();
    await sende(callId, "call.hangup");
    await waitForStoreStatePg(umgebung.srv, (stand) => anrufIn(stand, callId).billedAt, WARTE_FRIST_MS);
    assert.equal((await aktuellerAnruf(callId)).status, "completed");
    await warteAuf(() => umgebung.srv.stdout.includes(`[el-vorspann] nachlauf fehlgeschlagen call=${callId}`));
  } finally {
    umgebung.attrappe.steuerung.ergebnis = "fertig";
  }
});

test("3603-K6: Speichern des EL-Ergebnisses scheitert -> Logzeile nennt den Anruf, trotzdem abgerechnet", async () => {
  umgebung.attrappe.steuerung.ergebnis = "kaputt";
  try {
    const callId = await gebrueckterAnruf();
    await sende(callId, "call.hangup");
    await waitForStoreStatePg(umgebung.srv, (stand) => anrufIn(stand, callId).billedAt, WARTE_FRIST_MS);
    assert.equal((await aktuellerAnruf(callId)).status, "completed");
    await warteAuf(() => umgebung.srv.stdout.includes(`[el-vorspann] nachlauf fehlgeschlagen call=${callId}`));
  } finally {
    umgebung.attrappe.steuerung.ergebnis = "fertig";
  }
});
