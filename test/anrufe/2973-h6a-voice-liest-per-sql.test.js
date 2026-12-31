import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import express from "express";

import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { webhookEvents } from "../../src/telephony/registry.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser, warteBis } from "../pg-helpers.js";
import { auflegenUeber } from "./auflegen-ueber-attrappe.js";

const ZEITGRENZE_MS = 120_000;

const KUNDE = "t_h6a_kunde";
const ZIEL = "+4915112349944";
const ABSENDER = "+4930555000310";

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function zweiInstanzen() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  return { db, a, b, call };
}

async function zeile(db, id) {
  await setzeKontext(db, KUNDE);
  return (await db.query("SELECT status, answered_at FROM call WHERE id = $1", [id])).rows[0];
}

const sucheGestoert = (t, db) => stoereDatenbank(t, (text, werte) => db.query(text, werte), sucheUeberAlleKunden("call"));

function routen(store, protokoll) {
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
      lifecycle: {
        reattachActiveCall: async () => protokoll.anbindung,
      },
      finishCall: () => {},
      webhookEvents,
      providerFromHeaders: () => null,
      inboundSignatureVerifier: () => ({ verifyInboundSignature: () => false }),
      terminateAndBillCall: async () => {},
      billThunk: () => () => {},
      startInboundNachlauf: () => {},
      auflegen: auflegenUeber(() => ({})),
      inboundBridges: { armBindingDeadline: () => {} },
      vorspannAblauf: { behandle: async ({ call }) => protokoll.vorspann.push(call.id) },
    }),
  );
  return app;
}

const neuesProtokoll = () => ({
  vorspann: [],
  anbindung: { call: null, logUnknown: false },
});

async function mitServer(app, fn) {
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    await fn(async (pfad, felder = {}) => {
      const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}${pfad}`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(felder).toString(),
      });
      await antwort.text();
      return antwort;
    });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("H6a-5: /voice/status auf Instanz B findet den Anruf von Instanz A in der Datenbank und setzt answeredAt nicht, das Abheben zaehlt nur aus call.answered", async () => {
  const { db, b, call } = await zweiInstanzen();
  const protokoll = neuesProtokoll();
  await mitServer(routen(b, protokoll), async (post) => {
    const antwort = await post(`/voice/status?callId=${call.id}`, { CallStatus: "in-progress" });
    assert.equal(antwort.status, 200);
  });
  assert.equal((await zeile(db, call.id)).answered_at, null, "in-progress im Statusrueckruf setzt answeredAt nicht");
});

test("H6a-6: ein Endstatus an /voice/status mit Lesefehler antwortet 503, damit Telnyx erneut zustellt, und beendet den Anruf nicht", async (t) => {
  const { db, b, call } = await zweiInstanzen();
  const stoerung = await sucheGestoert(t, db);
  const protokoll = neuesProtokoll();
  protokoll.anbindung = { call: null, logUnknown: false, fehlgeschlagen: true };
  t.mock.method(console, "error", () => {});
  await mitServer(routen(b, protokoll), async (post) => {
    const antwort = await post(`/voice/status?callId=${call.id}`, { CallStatus: "completed" });
    assert.equal(antwort.status, 503);
  });
  await stoerung.beheben();
  const gespeichert = await zeile(db, call.id);
  assert.equal(gespeichert.status, "active");
  assert.equal(gespeichert.answered_at, null);
});

test("H6a-7: das Vorspann-Ereignis auf Instanz B erreicht den Ablauf mit dem Anruf von Instanz A", async () => {
  const { b, call } = await zweiInstanzen();
  const protokoll = neuesProtokoll();
  await mitServer(routen(b, protokoll), async (post) => {
    const antwort = await post(`/voice/vorspann?callId=${call.id}`, { event: "x" });
    assert.equal(antwort.status, 200);
  });
  assert.deepEqual(protokoll.vorspann, [call.id]);
});

test("H6a-8: das Vorspann-Ereignis mit Lesefehler antwortet 503, damit Telnyx erneut zustellt, und startet keinen Ablauf", async (t) => {
  const { db, b, call } = await zweiInstanzen();
  const stoerung = await sucheGestoert(t, db);
  const protokoll = neuesProtokoll();
  t.mock.method(console, "error", () => {});
  await mitServer(routen(b, protokoll), async (post) => {
    const antwort = await post(`/voice/vorspann?callId=${call.id}`, { event: "x" });
    assert.equal(antwort.status, 503);
  });
  await stoerung.beheben();
  assert.deepEqual(protokoll.vorspann, []);
});

test("H6a-9: das EL-Bein-Ereignis mit Lesefehler antwortet 200, damit Telnyx nicht erneut zustellt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { db, b, call } = await zweiInstanzen();
  const stoerung = await sucheGestoert(t, db);
  const fehlerausgabe = new EventEmitter();
  t.mock.method(console, "error", () => fehlerausgabe.emit("aenderung", "fehlerausgabe"));
  await mitServer(routen(b, neuesProtokoll()), async (post) => {
    const antwort = await post(`/voice/el-bein?callId=${call.id}`, { CallStatus: "answered" });
    assert.equal(antwort.status, 200);
  });
  await warteBis(t, { quellen: [fehlerausgabe] }, async () => (await stoerung.treffer()) > 0);
  await stoerung.beheben();
});

test("H6a-13: ein Endstatus an /voice/status ohne Anruf-Kennung und mit Lesefehler antwortet 503, damit Telnyx erneut zustellt", async (t) => {
  const { db, b } = await zweiInstanzen();
  const stoerung = await sucheGestoert(t, db);
  t.mock.method(console, "error", () => {});
  await mitServer(routen(b, neuesProtokoll()), async (post) => {
    const antwort = await post("/voice/status", { CallStatus: "completed", CallSid: "CA_h6a_13_unbekannt" });
    assert.equal(antwort.status, 503);
  });
  await stoerung.beheben();
});
