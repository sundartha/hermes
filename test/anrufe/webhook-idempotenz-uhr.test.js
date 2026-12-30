import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import express from "express";

import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { webhookEvents } from "../../src/telephony/registry.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const START = 1_000_000;
const SCHRITT_MS = 50;
const ANBIETER_WARTET_HOECHSTENS_MS = 15_000;
const ANRUFSID = "CA_uhr_1";
const FREMDE_ANTWORT = "<Response>vom-anderen-Prozess</Response>";
const EIGENE_ANTWORT = "<Response>selbst-verarbeitet</Response>";
const fremdeAntwort = () => ({ status: HTTP_OK, contentType: "text/xml", body: FREMDE_ANTWORT });

function ersteZustellungLaeuftSeit(alterMs, { fertigNachMs = Number.POSITIVE_INFINITY, uebernahme }) {
  return {
    annehmen: async () => ({ eigen: false, kennung: "k1", alterMs }),
    lies: async () => (Date.now() - START >= fertigNachMs ? { antwort: fremdeAntwort(), offen: false } : { offen: true }),
    uebernehmen: async () => uebernahme,
    freigeben: async () => undefined,
    beantworten: async () => undefined,
  };
}

const SELBST_UEBERNOMMEN = { eigen: true, kennung: "k2" };
const anderswoUebernommen = () => ({ eigen: false, kennung: "k3", alterMs: 0, antwort: fremdeAntwort() });

function appMit(ablage, beiEingang) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((_req, res, next) => {
    next();
    beiEingang(res);
  });
  app.use(
    makeVoiceRoutes({
      store: { webhookZustellung: ablage, getCall: (id) => (id === ANRUFSID ? { id: "call_uhr_1", status: "active" } : null) },
      config: withConfigNamespaces({
        skipTwilioSignatureCheck: true,
        machineDetection: { enabled: false, timeoutS: 25 },
        publicUrl: "https://hermes.test",
        elevenLabsInbound: { sipUser: "u", sipPassword: "p".repeat(32), begruessungslautEnabled: false },
      }),
      audit: () => {},
      voiceRender: { render: () => EIGENE_ANTWORT, turnDirectives: () => [], sayInCallVoice: () => [], followupTurnDirectives: () => [] },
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

const naechsteRunde = () => new Promise((weiter) => setImmediate(weiter));

async function zweiteZustellung(t, ablage) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: START });
  const ereignisse = new EventEmitter();
  let ausgang;
  const beiEingang = (res) => {
    ausgang = res;
    ereignisse.emit("aenderung");
  };
  const server = await new Promise((fertig) => {
    const srv = appMit(ablage, beiEingang).listen(0, "127.0.0.1", () => fertig(srv));
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise((fertig) => server.close(fertig));
  });
  const anfrage = abrufMitFrist(`http://127.0.0.1:${server.address().port}/voice/incoming`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallSid: ANRUFSID }).toString(),
  });
  anfrage.catch(() => null);
  await warteBis(t, { quellen: [ereignisse] }, () => ausgang !== undefined);
  await naechsteRunde();
  let vergangenMs = 0;
  while (!ausgang.headersSent && vergangenMs < ANBIETER_WARTET_HOECHSTENS_MS) {
    t.mock.timers.tick(SCHRITT_MS);
    vergangenMs += SCHRITT_MS;
    await naechsteRunde();
  }
  assert.ok(ausgang.headersSent, `keine Antwort binnen ${ANBIETER_WARTET_HOECHSTENS_MS} ms`);
  const antwort = await anfrage;
  return { nachMs: vergangenMs, status: antwort.status, text: await antwort.text() };
}

test("Doppelte Zustellung, die erste läuft seit 5 s und wird nie fertig: Die zweite wartet mindestens 9 s und antwortet spätestens nach 10 s selbst", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { nachMs, status, text } = await zweiteZustellung(t, ersteZustellungLaeuftSeit(5_000, { uebernahme: SELBST_UEBERNOMMEN }));

  assert.ok(nachMs > 9_000, `schon nach ${nachMs} ms beantwortet`);
  assert.ok(nachMs <= 10_000, `erst nach ${nachMs} ms beantwortet`);
  assert.equal(status, HTTP_OK);
  assert.equal(text, EIGENE_ANTWORT);
});

test("Doppelte Zustellung, die erste wird nach 3 s fertig: Die zweite bekommt binnen einer weiteren Sekunde deren Antwort", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { nachMs, status, text } = await zweiteZustellung(t, ersteZustellungLaeuftSeit(5_000, { fertigNachMs: 3_000, uebernahme: SELBST_UEBERNOMMEN }));

  assert.ok(nachMs >= 3_000 && nachMs <= 4_000, `nach ${nachMs} ms beantwortet`);
  assert.equal(status, HTTP_OK);
  assert.equal(text, FREMDE_ANTWORT);
});

test("Doppelte Zustellung, die erste läuft seit fast 15 s: Die zweite wird sofort beantwortet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { nachMs, status, text } = await zweiteZustellung(t, ersteZustellungLaeuftSeit(14_900, { uebernahme: SELBST_UEBERNOMMEN }));

  assert.equal(nachMs, 0);
  assert.equal(status, HTTP_OK);
  assert.equal(text, EIGENE_ANTWORT);
});

test("Doppelte Zustellung, nach Ablauf der Wartezeit übernimmt ein anderer Prozess: Seine Antwort geht hinaus", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { status, text } = await zweiteZustellung(t, ersteZustellungLaeuftSeit(5_000, { uebernahme: anderswoUebernommen() }));

  assert.equal(status, HTTP_OK);
  assert.equal(text, FREMDE_ANTWORT);
});

test("Doppelte Zustellung, das Lesen der ersten Antwort scheitert an der Datenbank, die Antwort liegt aber vor: Die zweite bekommt sie sofort", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ablage = {
    ...ersteZustellungLaeuftSeit(5_000, { uebernahme: anderswoUebernommen() }),
    lies: async () => {
      throw new Error("Connection terminated unexpectedly");
    },
  };

  const { nachMs, status, text } = await zweiteZustellung(t, ablage);

  assert.equal(text, FREMDE_ANTWORT);
  assert.equal(status, HTTP_OK);
  assert.equal(nachMs, 0);
});
