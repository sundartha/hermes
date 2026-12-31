import assert from "node:assert/strict";
import { test } from "node:test";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;

test("Telnyx holt die Ansage ohne Signatur ab, eine Meldung an Hermes ohne Signatur wird mit 403 abgelehnt", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { SKIP_TWILIO_SIGNATURE_CHECK: "false" } });
  try {
    const abruf = await abrufMitFrist(`${srv.localUrl}/voice/tts/unbekanntes-token`);
    assert.equal(abruf.status, HTTP_NOT_FOUND, "der Audio-Abruf braucht keine Anbieter-Signatur");

    const webhook = await abrufMitFrist(`${srv.localUrl}/voice/status`, { method: "POST" });
    assert.equal(webhook.status, HTTP_FORBIDDEN, "Webhooks unter /voice bleiben signaturpflichtig");
  } finally {
    await srv.stop();
  }
});
