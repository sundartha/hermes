import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_FORBIDDEN = 403;
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const FALSCHE_TELNYX_SIGNATUR = "bogus-telnyx-ed25519-signature";
const FALSCHE_TWILIO_SIGNATUR = "bogus-twilio-hmac-signature";
const FALSCHER_ZEITSTEMPEL = "1720700000";
const ANRUFER = "+4915112345678";

const signer = makeTelnyxSigner();
let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({ env: { SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64 } });
});

after(() => srv?.stop());

const zustellung = (pfad, kopfzeilen) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...kopfzeilen },
    body: new URLSearchParams({ From: ANRUFER }).toString(),
  });

test("Eine Zustellung mit falscher Signatur bekommt 403, und weder Signatur noch Zeitstempel noch Rufnummer stehen im Protokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telnyx = await zustellung("/voice/call-control?callId=x", {
    "telnyx-signature-ed25519": FALSCHE_TELNYX_SIGNATUR,
    "telnyx-timestamp": FALSCHER_ZEITSTEMPEL,
  });
  assert.equal(telnyx.status, HTTP_FORBIDDEN);
  const twilio = await zustellung("/voice/incoming", { "x-twilio-signature": FALSCHE_TWILIO_SIGNATUR });
  assert.equal(twilio.status, HTTP_FORBIDDEN);

  await srv.warteBis(t, () => srv.stdout.includes("path=/voice/call-control") && srv.stdout.includes("path=/voice/incoming"));
  for (const geheim of [FALSCHE_TELNYX_SIGNATUR, FALSCHE_TWILIO_SIGNATUR, FALSCHER_ZEITSTEMPEL, ANRUFER])
    assert.equal(srv.stdout.includes(geheim), false, `${geheim} steht im Protokoll:\n${srv.stdout}`);
});

test("Eine Zustellung mit gültiger Telnyx-Signatur wird angenommen", async () => {
  const zeit = String(nowSeconds());
  const koerper = new URLSearchParams({ From: ANRUFER }).toString();
  const antwort = await zustellung("/voice/status?callId=nope", {
    "telnyx-signature-ed25519": signer.sign(zeit, koerper),
    "telnyx-timestamp": zeit,
  });
  assert.equal(antwort.status, HTTP_OK);
});
