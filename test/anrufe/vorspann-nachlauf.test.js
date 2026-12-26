import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";

import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { PROVIDER_WEBHOOK_HARDCUT_MS } from "../../src/begriffe/turn-budget.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import { geschriebeneZeilen, protokolliereTranskript, transkriptGeschlossen } from "./transkript-protokoll.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";

const TENANT_ID = seedCall().tenantId;
const HTTP_OK = 200;
const HTTP_SERVER_FEHLER = 500;
const ZEITGRENZE_MS = 120_000;
const EINMAL = 1;
const AGENT_ID = "agent_3603";
const APP_ID = "cc_app_3603";
const PUBLIC_URL = "https://agent.test";
const FERTIG = "completed";
const EIGENE_NUMMER = "+491713920012";
const GESPRAECHSZEILEN = CONVERSATION_DONE_WITH_ANALYSIS.transcript.length;
const MIT_VORSPANN_ZEILE = GESPRAECHSZEILEN + EINMAL;
const EIGENE_ZUSAMMENFASSUNG = "Termin am Donnerstag vereinbart.";

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [umgebung.attrappe.ereignisse]);
const warteAufAnruf = (t, callId, bedingung) => umgebung.srv.warteBis(t, async () => bedingung(anrufIn(await umgebung.srv.leseSpeicher(), callId) ?? {}));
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
  if (steuerung.hangupFehler && req.url.endsWith("/actions/hangup")) {
    res.writeHead(HTTP_SERVER_FEHLER, { "content-type": "application/json" });
    return res.end(JSON.stringify({ errors: [{ code: "99", title: "Fehler" }] }));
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
    req.on("end", async () => {
      const anfrage = { method: req.method, path: req.url, roh };
      anfragen.push(anfrage);
      ereignisse.emit("aenderung");
      if (req.url.startsWith("/v1/convai/conversations/")) await steuerung.abrufWartet;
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
  umgebung.modell = await starteGelingendesZusammenfassungsModell(EIGENE_ZUSAMMENFASSUNG);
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
    ANTHROPIC_BASE_URL: umgebung.modell.url,
    FRISTEN_TAKT_MS: "40",
  };
  const seed = seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME, privateNumber: EIGENE_NUMMER }] });
  umgebung.srv = await starteHermesAufPglite({ env, seed });
  await protokolliereTranskript(umgebung.srv.sql);
}, { timeout: ZEITGRENZE_MS });

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
  await umgebung.modell.close();
}, { timeout: ZEITGRENZE_MS });

let zaehler = 0;
const anrufIn = (stand, id) => stand.calls.find((eintrag) => eintrag.id === id);
const aktuellerAnruf = async (id) => anrufIn(await umgebung.srv.leseSpeicher(), id);
const anbieterAnfragen = () => umgebung.attrappe.anfragen;
const elAnrufe = () => anbieterAnfragen().filter((anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage));
const abrufe = () => anbieterAnfragen().filter((anfrage) => anfrage.path.startsWith("/v1/convai/conversations/"));

function sende(callId, typ, { bein = calleeVon(callId), status, signal } = {}) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const roh = JSON.stringify({ data: { id: `evt-3603-${(zaehler += EINMAL)}`, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
    signal,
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

async function gebundenerAnruf(t) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      to: EIGENE_NUMMER,
      objective: "Termin am Donnerstag vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
    }),
  });
  const { callId } = await antwort.json();
  await sende(callId, "call.answered");
  await warteAuf(t, () => aktionen(umgebung.attrappe, calleeVon(callId), "playback_start").length === EINMAL);
  await warteAuf(t, () => elAnrufe().length > 0);
  await binde(callId);
  return callId;
}

async function gebrueckterAnruf(t) {
  const callId = await gebundenerAnruf(t);
  await sende(callId, "call.playback.ended", { status: FERTIG });
  await sende(callId, "call.answered", { bein: elVon(callId) });
  await warteAufAnruf(t, callId, (anruf) => anruf.bridgedAt);
  return callId;
}

const geschriebeneZeilenZahl = async (callId) => (await geschriebeneZeilen(umgebung.srv.sql, callId)).length;

async function pruefeNachlauf(t, callId) {
  await warteAuf(t, () => transkriptGeschlossen(umgebung.srv.sql, callId));
  const call = await aktuellerAnruf(callId);
  assert.equal(call.status, "completed");
  assert.equal(await geschriebeneZeilenZahl(callId), MIT_VORSPANN_ZEILE);
  assert.deepEqual(call.transcript, [], "nach dem Abschluss ist das Transkript geloescht");
  assert.equal(call.summary, EIGENE_ZUSAMMENFASSUNG, "die Zusammenfassung stammt von Hermes, nicht die Kurzfassung von ElevenLabs");
}

const wartenAufAbrechnung = (t, callId) => warteAufAnruf(t, callId, (anruf) => anruf.billedAt);

const nenntGescheitertenAbruf = (callId) => new RegExp(`(gescheitert|fehlgeschlagen)[^\\n]*call=${callId}`).test(umgebung.srv.stdout);

async function legtAufBevorElevenLabsFertigIst(t, callId, bein) {
  umgebung.attrappe.steuerung.ergebnis = "offen";
  await sende(callId, "call.hangup", { bein });
  await wartenAufAbrechnung(t, callId);
  const abrufeBisher = abrufe().length;
  await warteAuf(t, () => umgebung.modell.anfragen() > 0 || abrufe().length > abrufeBisher);
  assert.equal(umgebung.modell.anfragen(), 0, "solange ElevenLabs das Gespraech nicht fertig meldet, bewertet Hermes nichts");
}

test("3603-K1/K3: Angerufener legt nach der Bruecke auf -> sofort abgerechnet, Gespraechszeilen und Zusammenfassung folgen, sobald ElevenLabs fertig ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await gebrueckterAnruf(t);
  await legtAufBevorElevenLabsFertigIst(t, callId, calleeVon(callId));
  umgebung.attrappe.steuerung.ergebnis = "fertig";
  await pruefeNachlauf(t, callId);
});

test("3603-K2: EL-Bein legt zuerst auf -> sofort abgerechnet, Gespraechszeilen und Zusammenfassung folgen, Anruf completed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await gebrueckterAnruf(t);
  await legtAufBevorElevenLabsFertigIst(t, callId, elVon(callId));
  umgebung.attrappe.steuerung.ergebnis = "fertig";
  await pruefeNachlauf(t, callId);
});

test("3603-K4: Ergebnis beim Anbieter noch nicht fertig -> trotzdem abgerechnet, Anruf completed und noch ohne Zusammenfassung", { timeout: ZEITGRENZE_MS }, async (t) => {
  try {
    const callId = await gebrueckterAnruf(t);
    await legtAufBevorElevenLabsFertigIst(t, callId, calleeVon(callId));
    const { status, summary } = await aktuellerAnruf(callId);
    assert.deepEqual({ status, summary }, { status: "completed", summary: null });
  } finally {
    umgebung.attrappe.steuerung.ergebnis = "fertig";
  }
});

test("3603-K5: Angerufener legt waehrend des Vorspanns auf -> trotzdem abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await gebundenerAnruf(t);
  await sende(callId, "call.hangup");
  await warteAufAnruf(t, callId, (anruf) => anruf.billedAt);
  assert.equal((await aktuellerAnruf(callId)).status, "completed");
});

test("5137: Ende vor Bruecke mit ID -> Hermes fasst das Gespraech selbst zusammen und loescht danach die Zeilen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await gebundenerAnruf(t);
  assert.equal((await aktuellerAnruf(callId)).bridgedAt ?? null, null);
  await sende(callId, "call.hangup");
  await warteAufAnruf(t, callId, (anruf) => anruf.billedAt);
  await warteAufAnruf(t, callId, (anruf) => anruf.summary);
  await warteAuf(t, () => transkriptGeschlossen(umgebung.srv.sql, callId));
  assert.ok((await geschriebeneZeilenZahl(callId)) >= GESPRAECHSZEILEN, "die Zeilen des Gespraechs sind gespeichert worden");
  assert.deepEqual((await aktuellerAnruf(callId)).transcript, [], "nach der Zusammenfassung hat der Anruf keine Zeile mehr");
  assert.equal((await aktuellerAnruf(callId)).summary, EIGENE_ZUSAMMENFASSUNG, "die Zusammenfassung stammt von Hermes, nicht die Kurzfassung von ElevenLabs");
});

test("5137: Ende nach der Bruecke ruft das Ergebnis genau einmal ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await gebrueckterAnruf(t);
  await sende(callId, "call.hangup");
  await pruefeNachlauf(t, callId);
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  assert.equal(abrufe().length, EINMAL);
});

test("5137: Ergebnis nach Ende vor der Bruecke nicht speicherbar -> Logzeile nennt den Anruf, trotzdem abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  umgebung.attrappe.steuerung.ergebnis = "kaputt";
  try {
    const callId = await gebundenerAnruf(t);
    await sende(callId, "call.hangup");
    await warteAufAnruf(t, callId, (anruf) => anruf.billedAt);
    assert.equal((await aktuellerAnruf(callId)).status, "completed");
    await warteAuf(t, () => nenntGescheitertenAbruf(callId));
  } finally {
    umgebung.attrappe.steuerung.ergebnis = "fertig";
  }
});

test("3603-K6: Speichern des EL-Ergebnisses scheitert -> Logzeile nennt den Anruf, trotzdem abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  umgebung.attrappe.steuerung.ergebnis = "kaputt";
  try {
    const callId = await gebrueckterAnruf(t);
    await sende(callId, "call.hangup");
    await warteAufAnruf(t, callId, (anruf) => anruf.billedAt);
    assert.equal((await aktuellerAnruf(callId)).status, "completed");
    await warteAuf(t, () => nenntGescheitertenAbruf(callId));
  } finally {
    umgebung.attrappe.steuerung.ergebnis = "fertig";
  }
});

test("7219-K4: haengt der Ergebnisabruf beim Auflegen, kommt die 200 innerhalb der Webhook-Frist und das andere Bein wird genau einmal aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = umgebung;
  const callId = await gebrueckterAnruf(t);
  let freigeben;
  attrappe.steuerung.abrufWartet = new Promise((fertig) => (freigeben = fertig));
  try {
    const antwort = await sende(callId, "call.hangup", { signal: AbortSignal.timeout(PROVIDER_WEBHOOK_HARDCUT_MS) });
    assert.equal(antwort.status, HTTP_OK);
    await warteAuf(t, () => aktionen(attrappe, elVon(callId), "hangup").length >= EINMAL);
    await warteAuf(t, () => abrufe().length >= EINMAL);
    await warteAufAnruf(t, callId, (anruf) => anruf.billedAt);
    assert.equal((await aktuellerAnruf(callId)).summary, null, "abgerechnet wird, waehrend der Ergebnisabruf noch haengt");
  } finally {
    freigeben();
  }
  assert.equal(aktionen(attrappe, elVon(callId), "hangup").length, EINMAL);
  assert.equal(aktionen(attrappe, calleeVon(callId), "hangup").length, 0);
});

test("7219: scheitert beim Auflegen das andere Bein, steht das im Log und der Anruf wird trotzdem beendet, abgerufen und abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = await gebrueckterAnruf(t);
  attrappe.steuerung.hangupFehler = true;
  assert.equal((await sende(callId, "call.hangup")).status, HTTP_OK);
  await wartenAufAbrechnung(t, callId);
  await pruefeNachlauf(t, callId);
  assert.equal(aktionen(attrappe, elVon(callId), "hangup").length, EINMAL);
  assert.ok(srv.stdout.includes(`[el-vorspann] auflegen fehlgeschlagen call=${callId}:`), srv.stdout);
  assert.ok(!srv.stdout.includes(`[el-vorspann] nachlauf fehlgeschlagen call=${callId}`), srv.stdout);
});
