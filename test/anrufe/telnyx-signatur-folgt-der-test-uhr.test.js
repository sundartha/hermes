import assert from "node:assert/strict";
import { test } from "node:test";

import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const HTTP_VERBOTEN = 403;
const MS_PER_S = 1000;
const ABGELEHNT = "invalid inbound signature";
const AUSSERHALB_DES_FENSTERS_S = 600;
const INNERHALB_DES_FENSTERS_S = 240;

async function frischSigniertMelden(srv, signer) {
  const zeit = String(nowSeconds());
  const body = new URLSearchParams({ CallStatus: "completed" }).toString();
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=call_unbekannt`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "telnyx-signature-ed25519": signer.sign(zeit, body),
      "telnyx-timestamp": zeit,
    },
    body,
  });
  return { status: antwort.status, text: await antwort.text() };
}

async function meldenNachVorstellen(sekunden) {
  const signer = makeTelnyxSigner();
  const srv = await starteHermesAufPglite({
    env: { SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64 },
  });
  try {
    await uhrAnhalten(srv);
    await uhrVorstellen(srv, sekunden * MS_PER_S);
    return await frischSigniertMelden(srv, signer);
  } finally {
    await srv.stop();
  }
}

test("telnyx-signatur-folgt-der-test-uhr: um 600 s vorgestellt, weist Hermes einen frisch signierten Telnyx-Webhook ab", async () => {
  const antwort = await meldenNachVorstellen(AUSSERHALB_DES_FENSTERS_S);
  assert.equal(
    antwort.status,
    HTTP_VERBOTEN,
    "die Signaturpruefung liest die Zeit aus der Zeitquelle: steht die Test-Uhr 600 s vor dem Zeitstempel, " +
      "liegt der frisch signierte Webhook ausserhalb des Replay-Fensters von 300 s (REPLAY_WINDOW_S in " +
      "src/telephony/adapters/telnyx/signature.ts) und wird fail-closed mit 403 abgewiesen",
  );
  assert.equal(antwort.text, ABGELEHNT);
});

test("telnyx-signatur-folgt-der-test-uhr: um 240 s vorgestellt, nimmt Hermes einen frisch signierten Telnyx-Webhook an", async () => {
  const antwort = await meldenNachVorstellen(INNERHALB_DES_FENSTERS_S);
  assert.notEqual(
    antwort.status,
    HTTP_VERBOTEN,
    "steht die Test-Uhr 240 s vor dem Zeitstempel, liegt der frisch signierte Webhook im Replay-Fenster von 300 s",
  );
  assert.notEqual(antwort.text, ABGELEHNT);
});
