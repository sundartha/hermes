import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import express from "express";

import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { webhookEvents } from "../../src/telephony/registry.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const TOKEN_GRENZE = 128;
const JSON_KOPF = { "content-type": "application/json" };
const FORM_KOPF = { "content-type": "application/x-www-form-urlencoded" };
const UNGUELTIG = { error: "invalid_body" };

const TON = Buffer.from([1, 2, 3]);

async function mitTtsAbruf(run, entnimm = async () => ({ contentType: "audio/mpeg", bytes: TON })) {
  const app = express();
  app.use(
    makeVoiceRoutes({
      store: { leseCall: async () => null, leseCallUngebunden: async () => null, anrufHierBewacht: () => false, save: () => {}, recordWebhookAnchors: () => {} },
      config: withConfigNamespaces({ skipTwilioSignatureCheck: true, machineDetection: { enabled: false, timeoutS: 25 } }),
      audit: () => {},
      voiceRender: { render: () => "<Response/>", turnDirectives: () => [], sayInCallVoice: () => [], followupTurnDirectives: () => [] },
      directiveSynth: { synthesizeDirectiveAudio: async (_c, d) => d },
      ttsStore: { takeOnce: entnimm },
      lifecycle: { reattachActiveCall: async () => ({ call: null }) },
      finishCall: () => {},
      webhookEvents,
      providerFromHeaders: () => null,
      inboundSignatureVerifier: () => ({ verifyInboundSignature: () => false }),
      terminateAndBillCall: async () => {},
      billThunk: () => () => {},
      startInboundNachlauf: () => {},
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    return await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

for (const [name, token] of [
  ["mit 129 Zeichen", "x".repeat(TOKEN_GRENZE + 1)],
  ["mit Ausrufezeichen am Anfang", "%21abc"],
  ["mit Ausrufezeichen am Ende", "abc%21"],
  ["mit Leerzeichen", "ab%20cd"],
  ["mit Punkt", "ab.cd"],
  ["mit Schrägstrich", "ab%2Fcd"],
])
  test(`Der Audio-Abruf mit einem Token ${name} liefert keinen Ton, sondern 404`, async () => {
    await mitTtsAbruf(async (basis) => {
      assert.equal((await abrufMitFrist(`${basis}/voice/tts/${token}`)).status, HTTP_NOT_FOUND);
    });
  });

for (const [name, token] of [
  ["mit 128 Zeichen", "x".repeat(TOKEN_GRENZE)],
  ["aus Buchstaben, Ziffern, Binde- und Unterstrich", "a-B_9"],
])
  test(`Der Audio-Abruf mit einem Token ${name} liefert den Ton`, async () => {
    await mitTtsAbruf(async (basis) => {
      const res = await abrufMitFrist(`${basis}/voice/tts/${token}`);
      assert.equal(res.status, HTTP_OK);
      assert.equal(res.headers.get("content-type"), "audio/mpeg");
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), TON);
    });
  });

test("Ist die Audio-Ablage nicht lesbar, antwortet der Audio-Abruf mit 404, statt zu hängen", async () => {
  await mitTtsAbruf(
    async (basis) => {
      assert.equal((await abrufMitFrist(`${basis}/voice/tts/abc`)).status, HTTP_NOT_FOUND);
    },
    () => Promise.reject(new Error("Ablage kaputt")),
  );
});

const FALSCHE_MELDUNGEN = [
  ["status", { CallSid: 5 }],
  ["status", { CallDuration: {} }],
  ["status", { HangupSource: 1 }],
  ["status", { SipHangupCause: 1 }],
  ["el-bein", { CallStatus: ["completed"] }],
  ["vorspann", { data: "x" }],
  ["vorspann", { data: { event_type: 5 } }],
  ["vorspann", { data: { payload: { call_control_id: 5 } } }],
  ["vorspann", { data: { payload: { status: 5 } } }],
];

const ECHTE_MELDUNGEN = [
  ["status", { CallStatus: "ringing", CallDuration: 3, CallSid: "x" }],
  ["status", { CallDuration: "3", HangupSource: "callee", SipHangupCause: "486" }],
  ["el-bein", { CallStatus: "ringing" }],
  ["vorspann", { data: { event_type: "call.answered", payload: { call_control_id: "cc_unbekannt", status: "x" } } }],
  ["vorspann", { data: { event_type: "call.hangup" } }],
  ["vorspann", {}],
  ["el-rueckfall", {}],
];

const echterAnruf = (stelle) => `call_echt_${stelle}`;

let srv;

before(async () => {
  const kennungen = ["call_falsch", "call_falscher_status", "call_richtiger_status", ...ECHTE_MELDUNGEN.map((_, stelle) => echterAnruf(stelle))];
  srv = await starteHermesAufTestdatenbank({
    seed: seedState({ calls: kennungen.map((id) => seedCall({ id, status: "active", provider: "telnyx" })) }),
  });
}, { timeout: 120_000 });

after(() => srv?.stop());

const sende = (pfad, { kopf = JSON_KOPF, body }) => abrufMitFrist(`${srv.localUrl}/voice/${pfad}`, { method: "POST", headers: kopf, body });
const anrufMit = async (id) => (await srv.leseSpeicher()).calls.find((call) => call.id === id);

test("Eine Statusmeldung mit falschen Typen wird mit 400 abgewiesen und beendet den Anruf nicht, eine richtige beendet ihn", async (t) => {
  const abgewiesen = await sende("status?callId=call_falscher_status", { body: JSON.stringify({ CallStatus: "failed", HangupCause: ["x"] }) });
  assert.equal(abgewiesen.status, HTTP_BAD_REQUEST);
  assert.deepEqual(await abgewiesen.json(), UNGUELTIG);

  const formular = new URLSearchParams({ CallStatus: "failed", HangupCause: "x" }).toString();
  assert.equal((await sende("status?callId=call_richtiger_status", { kopf: FORM_KOPF, body: formular })).status, HTTP_OK);
  await srv.warteBis(t, async () => (await anrufMit("call_richtiger_status")).endedAt);

  const { status, endedAt } = await anrufMit("call_falscher_status");
  assert.deepEqual({ status, endedAt }, { status: "active", endedAt: null });
});

for (const [weg, koerper] of FALSCHE_MELDUNGEN)
  test(`Die Meldung ${JSON.stringify(koerper)} an /voice/${weg} hat einen falschen Typ und wird mit 400 abgewiesen`, async () => {
    const res = await sende(`${weg}?callId=call_falsch`, { body: JSON.stringify(koerper) });
    assert.equal(res.status, HTTP_BAD_REQUEST);
    assert.deepEqual(await res.json(), UNGUELTIG);
  });

for (const [stelle, [weg, koerper]] of ECHTE_MELDUNGEN.entries())
  test(`Die Meldung ${JSON.stringify(koerper)} an /voice/${weg} nimmt Hermes mit 200 an`, async () => {
    const res = await sende(`${weg}?callId=${echterAnruf(stelle)}`, { body: JSON.stringify(koerper) });
    assert.equal(res.status, HTTP_OK);
  });

for (const weg of ["status", "el-bein", "vorspann", "el-rueckfall"])
  test(`/voice/${weg} weist eine callId, die kein Text ist, mit 400 ab`, async () => {
    for (const abfrage of ["callId=a&callId=b", "callId[x]=b"]) {
      const res = await sende(`${weg}?${abfrage}`, { body: "{}" });
      assert.equal(res.status, HTTP_BAD_REQUEST, abfrage);
      assert.deepEqual(await res.json(), UNGUELTIG);
    }
  });
