import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { starteHermesAufTestdatenbank, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { makeTelnyxSigner, vorspannUmgebung } from "../anrufe/el-bein-attrappe.js";
import { vorspannMandantenUmgebung } from "./vorspann-fahrzeug.js";
import { FAILURE_REASON_TEXTS } from "../../src/i18n/eingang.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const TO = "+4915112345678";
const TELNYX_PROVIDER_STATUS = 403;
const HTTP_UPSTREAM_ERROR = 502;
const HTTP_OK = 200;
const TTS_PFAD = "/v1/text-to-speech/";
const AUDIO_BYTES = 200_000;
const BESTANDSTEXT_MUSTER = /\(Status: failed\)$/;

async function startFailingVoiceMock() {
  const server = http.createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      if (req.url.startsWith(TTS_PFAD)) {
        res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
        return res.end(Buffer.alloc(AUDIO_BYTES, 1));
      }
      res.writeHead(TELNYX_PROVIDER_STATUS, { "content-type": "application/json" });
      res.end(JSON.stringify({ errors: [{ code: "90003", title: "Forbidden" }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const TELNYX_OWNER = { e164: "+13125550100", provider: "telnyx", providerAgentPhoneNumberId: "phnum_ablehnung" };
const telnyxEnv = (voiceMock) => ({
  ...vorspannUmgebung({ attrappe: voiceMock, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "abl" }),
  ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
  TELNYX_API_KEY: "KEYtest-secret",
  TELNYX_CONNECTION_ID: "conn_test",
  TELNYX_ACCOUNT_SID: "acct_test",
});

function placeCall(srv) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: TO, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });
}

function notPlacedPhraseFor(language) {
  const bundle = FAILURE_REASON_TEXTS[language] || FAILURE_REASON_TEXTS.en;
  return bundle.phrases["not-placed"];
}

test("Start-Ablehnung des Anbieters (403): der Anruf traegt den Grund, die Antwort keinen Rohtext, und die Benachrichtigung nennt den Grund", async () => {
  const voiceMock = await startFailingVoiceMock();
  const srv = await starteHermesAufTestdatenbank({ env: telnyxEnv(voiceMock), ownerNumber: TELNYX_OWNER });
  try {
    const res = await placeCall(srv);
    const body = await res.json();

    assert.equal(res.status, HTTP_UPSTREAM_ERROR, "Provider-Ablehnung -> kategorisierte 502-Antwort");
    assert.deepEqual(body, { error: "provider_rejected", providerStatus: 403 });
    assert.ok(!body.error.includes("Forbidden"), "kein Telnyx-Rohtext (title) an den Client");
    assert.ok(!body.error.includes("90003"), "kein Telnyx-Rohtext (code) an den Client");

    const outboundCalls = (await srv.leseSpeicher()).calls.filter((entry) => entry.direction === "outbound" && entry.to === TO);
    assert.equal(outboundCalls.length, 1, "der Anruf ist trotz Ablehnung persistiert");
    const callId = outboundCalls[0].id;

    const callRes = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}`);
    const call = await callRes.json();
    assert.equal(call.status, "failed");
    assert.equal(
      call.failureReason,
      "not-placed:start-403",
      "die Start-Ablehnung MUSS einen Grund tragen - auch auf dem TeXML-Weg",
    );

    const { rows } = await srv.sql("SELECT ended_at IS NOT NULL AS beendet FROM call WHERE id = $1", [callId]);
    assert.deepEqual(rows, [{ beendet: true }], "der abgelehnte Anruf hat einen Endzeitpunkt");

    await srv.hintergrund.abwarten();
    const stateRes = await abrufMitFrist(`${srv.localUrl}/api/state`);
    const state = await stateRes.json();
    const notification = state.notifications.find((item) => item.callId === callId);
    assert.ok(notification, "es muss eine Benachrichtigung zu diesem Anruf geben");
    const phrase = notPlacedPhraseFor(call.language);
    assert.ok(notification.body.includes(phrase), `Notification traegt nicht die Grund-Phrase: ${notification.body}`);
    assert.ok(
      !BESTANDSTEXT_MUSTER.test(notification.body),
      `Notification darf nicht auf den grundlosen Bestandstext zurueckfallen: ${notification.body}`,
    );
  } finally {
    await srv.stop();
    await voiceMock.close();
  }
});
