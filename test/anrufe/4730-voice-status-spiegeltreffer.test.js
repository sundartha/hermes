import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import express from "express";
import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { webhookEvents } from "../../src/telephony/registry.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { seedCall } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const FREMD = "s4730_fremd";

async function statusEreignis(t, anbinden, erwarteteFehler) {
  const aufrufe = [];
  const angenommen = [];
  const ereignisse = new EventEmitter();
  const call = seedCall({ id: FREMD, twilioSid: `CA_${FREMD}`, status: "active", provider: "telnyx" });
  const store = {
    leseCall: async (id) => (id === FREMD || id === call.twilioSid ? call : null),
    leseCallUngebunden: async (id) => (id === FREMD || id === call.twilioSid ? call : null),
    anrufHierBewacht: () => false,
    save: () => {},
    markAnswered: async (id) => {
      angenommen.push(id);
      ereignisse.emit("aenderung");
    },
    recordWebhookAnchors: () => {},
  };
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(
    makeVoiceRoutes({
      store,
      config: withConfigNamespaces({ skipTwilioSignatureCheck: true, machineDetection: { enabled: false, timeoutS: 25 } }),
      audit: () => {},
      voiceRender: { render: () => "<Response/>", turnDirectives: () => [], sayInCallVoice: () => [], followupTurnDirectives: () => [] },
      directiveSynth: { synthesizeDirectiveAudio: async (_c, d) => d },
      ttsStore: { takeOnce: async () => null },
      lifecycle: {
        reattachActiveCall: async (id) => {
          aufrufe.push(id);
          ereignisse.emit("aenderung");
          return anbinden();
        },
      },
      finishCall: () => {},
      webhookEvents,
      providerFromHeaders: () => null,
      inboundSignatureVerifier: () => ({ verifyInboundSignature: () => false }),
      terminateAndBillCall: async () => {},
      billThunk: () => () => {},
      startInboundNachlauf: () => {},
    }),
  );
  const fehler = [];
  const original = console.error;
  console.error = (...a) => {
    fehler.push(a.join(" "));
    ereignisse.emit("aenderung");
  };
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/voice/status?callId=${FREMD}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallStatus: "in-progress" }).toString(),
    });
    await antwort.text();
    await warteBis(t, { quellen: [ereignisse] }, () => aufrufe.length > 0 && fehler.length >= erwarteteFehler);
  } finally {
    console.error = original;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  return { aufrufe, fehler, angenommen };
}

test("Status mit gelesener Zeile: genau ein Aufruf der Wiederanbindung, kein Verwerfen im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { aufrufe, fehler, angenommen } = await statusEreignis(t, async () => ({ call: null, fehlgeschlagen: true }), 0);
  assert.deepEqual(aufrufe, [FREMD]);
  assert.deepEqual(angenommen, [], "Der Statusrueckruf markiert den Anruf nicht als abgehoben");
  assert.deepEqual(fehler, []);
});

test("Status mit gelesener Zeile: abgelehnte Wiederanbindung wird mit Praefix und callId protokolliert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { aufrufe, fehler, angenommen } = await statusEreignis(t, () => Promise.reject(new Error("Datenbank haengt")), 1);
  assert.deepEqual(aufrufe, [FREMD]);
  assert.deepEqual(angenommen, [], "Der Statusrueckruf markiert den Anruf nicht als abgehoben");
  assert.deepEqual(fehler, [`[voice/status] Wiederanbindung abgelehnt (callId=${FREMD}): Datenbank haengt`]);
});
