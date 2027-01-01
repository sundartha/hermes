import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { webhookEvents } from "../../src/telephony/registry.ts";
import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { seedCall } from "../helpers.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_h5c2a_kunde";
const UNBEKANNT = "h5c2a_unbekannt";

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

const db = await testdatenbankAlsRolleOhneSuperuser();
const a = await neueInstanz(db);
await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
const b = await neueInstanz(db);

async function anrufVonInstanzA(twilioSid) {
  const call = a.createCall({ direction: "outbound", from: "+4930555000310", to: "+4915112349944", goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(Object.assign(call, { twilioSid }).id);
  return call.id;
}

function routenVon(store, reattachActiveCall) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(
    makeVoiceRoutes({
      store,
      config: withConfigNamespaces({
        skipTwilioSignatureCheck: true,
        machineDetection: { enabled: false, timeoutS: 25 },
        publicUrl: "https://hermes.test",
        elevenLabsInbound: { sipUser: "u", sipPassword: "p".repeat(32), begruessungslautEnabled: false },
      }),
      audit: () => {},
      voiceRender: { render: () => "<Response/>", turnDirectives: () => [], sayInCallVoice: () => [], followupTurnDirectives: () => [] },
      directiveSynth: { synthesizeDirectiveAudio: async (_call, directives) => directives },
      ttsStore: { takeOnce: async () => null },
      lifecycle: { reattachActiveCall },
      finishCall: () => {},
      webhookEvents,
      providerFromHeaders: () => null,
      inboundSignatureVerifier: () => ({ verifyInboundSignature: () => false }),
      terminateAndBillCall: async () => {},
      billThunk: () => () => {},
      startInboundNachlauf: () => {},
    }),
  );
  return app;
}

const uebernimmMit = (store) => async (callId) => ({ call: await store.attachActiveCall(callId), logUnknown: false });

async function meldungAn(app, pfad, felder) {
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}${pfad}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(felder).toString(),
    });
    await antwort.text();
    return antwort.status;
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

for (const { meldung, pfad, felder, leitung = "" } of [
  { meldung: "eine Statusmeldung mit der Anruf-Kennung", pfad: (callId) => `/voice/status?callId=${callId}`, felder: { CallStatus: "in-progress" } },
  { meldung: "eine Statusmeldung nur mit der Leitungskennung", pfad: () => "/voice/status", felder: { CallSid: "CA_h5c2a_leitung", CallStatus: "in-progress" }, leitung: "CA_h5c2a_leitung" },
  { meldung: "der Rueckfall von ElevenLabs", pfad: (callId) => `/voice/el-rueckfall?callId=${callId}`, felder: {} },
]) {
  test(`Erreicht ${meldung} zu einem laufenden Anruf von Instanz A die Instanz B, bewacht B ihn danach mit und haelt ihn nicht fuer abgehoben`, async () => {
    const callId = await anrufVonInstanzA(leitung);
    assert.equal(b.anrufHierBewacht(callId), false);

    assert.equal(await meldungAn(routenVon(b, uebernimmMit(b)), pfad(callId), felder), 200);
    await offeneArbeitAbwarten();

    assert.equal(b.anrufHierBewacht(callId), true);
    assert.equal((await b.leseCall(callId)).answeredAt, null, "abgehoben ist ein Anruf erst mit call.answered");
  });
}

for (const { meldung, pfad, felder } of [
  { meldung: "Statusmeldung mit unbekannter Anruf-Kennung", pfad: `/voice/status?callId=${UNBEKANNT}`, felder: { CallStatus: "in-progress" } },
  { meldung: "Statusmeldung mit unbekannter Leitungskennung ohne Anruf-Kennung", pfad: "/voice/status", felder: { CallSid: "CA_unbekannt", CallStatus: "in-progress" } },
  { meldung: "Statusmeldung ohne jede Kennung", pfad: "/voice/status", felder: { CallStatus: "completed" } },
  { meldung: "Meldung zum Rueckfall von ElevenLabs mit unbekannter Anruf-Kennung", pfad: `/voice/el-rueckfall?callId=${UNBEKANNT}`, felder: {} },
]) {
  test(`Eine ${meldung} beantwortet Hermes mit 200`, async () => {
    assert.equal(await meldungAn(routenVon(b, uebernimmMit(b)), pfad, felder), 200);
    await offeneArbeitAbwarten();
  });
}

const FREMD = seedCall({ id: "h5c2a_instanz_b", status: "active", provider: "telnyx" });
const kenntNurDenFremden = { leseCall: async (id) => (id === FREMD.id ? FREMD : null), anrufHierBewacht: () => false };

for (const [pfad, felder] of [
  ["/voice/status", { CallStatus: "in-progress" }],
  ["/voice/el-rueckfall", {}],
]) {
  for (const [uebernahme, ergebnis] of [
    ["haengt", () => new Promise(() => {})],
    ["abgelehnt wird", () => Promise.reject(new Error("Datenbank haengt"))],
  ]) {
    test(`Meldung an ${pfad}: Hermes antwortet auch dann mit 200, wenn die Uebernahme des Anrufs ${uebernahme}`, async (t) => {
      t.mock.method(console, "error", () => {});
      assert.equal(await meldungAn(routenVon(kenntNurDenFremden, ergebnis), `${pfad}?callId=${FREMD.id}`, felder), 200);
    });
  }
}
