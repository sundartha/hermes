import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { config } from "../../src/config.ts";
import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { voiceRenderer, webhookEvents } from "../../src/telephony/registry.ts";
import { poolAufTestdatenbank } from "../abrechnung/server-mit-testdatenbank.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const KUNDE = "t_h6b_kunde";
const ZIEL = "+4915112349955";
const ABSENDER = "+4930555000320";
const KEEPALIVE = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
const UNTER_DER_WARTEZEIT_AUF_EINE_FREMDE_ANTWORT_MS = 12_000;
const STOERUNGSANSAGE = LOCALES.en.turnErrorSpeech;

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

Object.assign(config.store, pgSpeicherKonfiguration("postgres://h6b.invalid/hermes"));
config.auth.webhookZustellungSecret = WEBHOOK_ZUSTELLUNG_SECRET;
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
const b = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);

async function anrufAufAndererInstanz(twilioSid) {
  const a = makePgStore(runnerFuer(db));
  await a.init();
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(Object.assign(call, { twilioSid }).id);
}

function appMit(store, beiAnkunft = () => {}) {
  const app = express();
  app.use((_req, _res, next) => {
    beiAnkunft();
    next();
  });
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
      voiceRender: { render: (direktiven) => voiceRenderer("telnyx").renderDirectives(direktiven), turnDirectives: () => [], sayInCallVoice: () => [], followupTurnDirectives: () => [] },
      directiveSynth: { synthesizeDirectiveAudio: async (_call, directives) => directives },
      ttsStore: { takeOnce: async () => null },
      lifecycle: { reattachActiveCall: async () => ({ call: null, logUnknown: false }) },
      finishCall: () => {},
      webhookEvents,
      providerFromHeaders: () => null,
      inboundSignatureVerifier: () => ({ verifyInboundSignature: () => false }),
      terminateAndBillCall: async () => {},
      billThunk: () => () => {},
      startInboundNachlauf: () => {},
      inboundBridges: { armBindingDeadline: () => {} },
      vorspannAblauf: { behandle: async () => {} },
    }),
  );
  return app;
}

async function mitServer(app, fn) {
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    await fn((pfad, felder = {}) =>
      abrufMitFrist(`http://127.0.0.1:${server.address().port}${pfad}`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(felder).toString(),
      }),
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function hoertStoerungsansage(antwort) {
  const texml = await antwort.text();
  assert.equal(antwort.status, 200);
  assert.ok(texml.includes(STOERUNGSANSAGE), `der Anrufer soll „${STOERUNGSANSAGE}“ hören, bekommen:\n${texml}`);
  assert.match(texml, /<Hangup\/>/);
}

const stoereLesen = (t) => stoereDatenbank(t, (text, werte) => db.query(text, werte), sucheUeberAlleKunden("call"));

test("H6b-6: kann Hermes beim Eingang eines Anrufs die Datenbank nicht lesen, hoert der Anrufer eine Stoerungsansage; stellt Telnyx nach der Reparatur noch einmal zu, wird gleich normal geantwortet", { timeout: UNTER_DER_WARTEZEIT_AUF_EINE_FREMDE_ANTWORT_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  await anrufAufAndererInstanz("CA_h6b_6");
  const stoerung = await stoereLesen(t);
  await mitServer(appMit(b), async (post) => {
    await hoertStoerungsansage(await post("/voice/incoming", { CallSid: "CA_h6b_6" }));
    await stoerung.beheben();
    assert.equal(await (await post("/voice/incoming", { CallSid: "CA_h6b_6" })).text(), KEEPALIVE);
  });
});

test("H6b-7: stellt Telnyx denselben Anruf zweimal gleichzeitig zu und ist die Datenbank nicht lesbar, bekommen beide Zustellungen die Stoerungsansage", async (t) => {
  t.mock.method(console, "error", () => {});
  await anrufAufAndererInstanz("CA_h6b_7");
  const stoerung = await stoereLesen(t);
  const beideAngekommen = Promise.withResolvers();
  let ankuenfte = 0;
  const beiAnkunft = () => {
    ankuenfte += 1;
    if (ankuenfte === 2) setImmediate(beideAngekommen.resolve);
  };
  const store = { ...b, leseCallUngebunden: (id) => beideAngekommen.promise.then(() => b.leseCallUngebunden(id)) };
  await mitServer(appMit(store, beiAnkunft), async (post) => {
    const antworten = await Promise.all([post("/voice/incoming", { CallSid: "CA_h6b_7" }), post("/voice/incoming", { CallSid: "CA_h6b_7" })]);
    for (const antwort of antworten) await hoertStoerungsansage(antwort);
  });
  await stoerung.beheben();
});
