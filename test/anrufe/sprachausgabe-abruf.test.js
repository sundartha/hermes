import assert from "node:assert/strict";
import { test } from "node:test";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const SIGNATURZEILE = "[voice-signature]";

test("voice.js: GET /voice/tts/:token wird VOR der /voice-Signatur-MW registriert (INV-4)", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { SKIP_TWILIO_SIGNATURE_CHECK: "false" } });
  try {
    const abruf = await abrufMitFrist(`${srv.localUrl}/voice/tts/unbekanntes-token`);
    assert.equal(abruf.status, HTTP_NOT_FOUND, "der Audio-Abruf braucht keine Anbieter-Signatur");
    assert.ok(
      !srv.stdout.includes(SIGNATURZEILE),
      `TTS-Abruf lief durch die Signaturprüfung:\n${srv.stdout}`,
    );

    const webhook = await abrufMitFrist(`${srv.localUrl}/voice/status`, { method: "POST" });
    assert.equal(webhook.status, HTTP_FORBIDDEN, "Webhooks unter /voice bleiben signaturpflichtig");
  } finally {
    await srv.stop();
  }
});

test("voice.js Gegenprobe: ein gueltig signierter Webhook passiert die /voice-Signaturpruefung", async () => {
  const signer = makeTelnyxSigner();
  const srv = await starteHermesAufTestdatenbank({
    env: { SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64 },
  });
  try {
    const zeit = String(nowSeconds());
    const body = new URLSearchParams({ CallSid: "CAgegenprobe" }).toString();
    const webhook = await abrufMitFrist(`${srv.localUrl}/voice/status`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "telnyx-signature-ed25519": signer.sign(zeit, body),
        "telnyx-timestamp": zeit,
      },
      body,
    });
    assert.equal(webhook.status, HTTP_OK);
    assert.ok(!srv.stdout.includes(SIGNATURZEILE), srv.stdout);
  } finally {
    await srv.stop();
  }
});
