import assert from "node:assert/strict";
import { test } from "node:test";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { config } from "../../src/config.ts";
import { inboundSignatureVerifier } from "../../src/telephony/registry.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_FORBIDDEN = 403;
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const ERWARTETE_SIGNATURZEILEN = 3;

test("telnyx-Header -> Telnyx-Pfad (korrekte Ed25519-Signatur -> true)", () => {
  const signer = makeTelnyxSigner();
  config.telephony.telnyxPublicKey = signer.publicKeyBase64;
  const ts = String(nowSeconds());
  const rawBody = Buffer.from(JSON.stringify({ data: {} }));
  const ok = inboundSignatureVerifier().verifyInboundSignature({
    headers: { "telnyx-signature-ed25519": signer.sign(ts, rawBody), "telnyx-timestamp": ts },
    rawBody,
  });
  assert.equal(ok, true);
});

test("kein erkannter Provider-Header -> false (fail-closed)", () => {
  const verify = (headers) =>
    inboundSignatureVerifier().verifyInboundSignature({ headers, rawBody: Buffer.from("{}") });
  assert.equal(verify({}), false);
  assert.equal(verify({ "x-twilio-signature": "irgendwas" }), false);
});

const BOGUS_TELNYX_SIG = "bogus-telnyx-ed25519-signature";
const BOGUS_TWILIO_SIG = "bogus-twilio-hmac-signature";
const BOGUS_TS = "1720700000";
const CALLER_E164 = "+4915112345678";

const post = (srv, path, headers) =>
  abrufMitFrist(`${srv.localUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams({ From: CALLER_E164 }).toString(),
  });

test("OBS-3: ungueltige Inbound-Signatur -> 403 + PII-freie Logzeile mit Provider-Herkunft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({ env: { SKIP_TWILIO_SIGNATURE_CHECK: "false" } });
  try {
    const rTelnyx = await post(srv, "/voice/call-control?callId=x", {
      "telnyx-signature-ed25519": BOGUS_TELNYX_SIG,
      "telnyx-timestamp": BOGUS_TS,
    });
    assert.equal(rTelnyx.status, HTTP_FORBIDDEN);
    await srv.warteBis(t, () => /\[voice-signature\][^\n]*path=\/voice\/call-control[^\n]*provider=telnyx/.test(srv.stdout));

    const rTwilio = await post(srv, "/voice/incoming", { "x-twilio-signature": BOGUS_TWILIO_SIG });
    assert.equal(rTwilio.status, HTTP_FORBIDDEN);
    await srv.warteBis(t, () => /\[voice-signature\][^\n]*path=\/voice\/incoming[^\n]*provider=unknown/.test(srv.stdout));

    const rUnknown = await post(srv, "/voice/status", {});
    assert.equal(rUnknown.status, HTTP_FORBIDDEN);
    await srv.warteBis(t, () => /\[voice-signature\][^\n]*path=\/voice\/status[^\n]*provider=unknown/.test(srv.stdout));

    const lines = srv.stdout.split("\n").filter((zeile) => zeile.includes("[voice-signature]"));
    assert.ok(
      lines.length >= ERWARTETE_SIGNATURZEILEN,
      `drei OBS-3-Zeilen erwartet:\n${srv.stdout}`,
    );
    for (const zeile of lines) {
      assert.ok(!zeile.includes(BOGUS_TELNYX_SIG), `Telnyx-Signatur-Wert im Log: ${zeile}`);
      assert.ok(!zeile.includes(BOGUS_TWILIO_SIG), `Twilio-Signatur-Wert im Log: ${zeile}`);
      assert.ok(!zeile.includes(BOGUS_TS), `Timestamp im Log: ${zeile}`);
      assert.ok(!zeile.includes(CALLER_E164), `E.164 im Log (PII): ${zeile}`);
      assert.ok(!/rawBody/i.test(zeile), `rawBody im Log: ${zeile}`);
    }
  } finally {
    await srv.stop();
  }
});

test("OBS-3: uebersprungene Signaturpruefung (skip=true) erzeugt KEINE [voice-signature]-Zeile", async () => {
  const srv = await starteHermesAufTestdatenbank();
  try {
    const res = await post(srv, "/voice/status?callId=nope", {});
    assert.notEqual(res.status, HTTP_FORBIDDEN, "skip=true darf nicht am Signatur-Gate 403en");
    assert.ok(
      !srv.stdout.includes("[voice-signature]"),
      `keine OBS-3-Zeile bei uebersprungener Pruefung erwartet:\n${srv.stdout}`,
    );
  } finally {
    await srv.stop();
  }
});

test("OBS-3 Gegenprobe: gueltige Telnyx-Signatur passiert das Signatur-Gate ohne [voice-signature]-Zeile", async () => {
  const signer = makeTelnyxSigner();
  const srv = await starteHermesAufTestdatenbank({
    env: { SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64 },
  });
  try {
    const ts = String(nowSeconds());
    const body = new URLSearchParams({ From: CALLER_E164 }).toString();
    const res = await post(srv, "/voice/status?callId=nope", {
      "telnyx-signature-ed25519": signer.sign(ts, body),
      "telnyx-timestamp": ts,
    });
    assert.equal(res.status, HTTP_OK);
    assert.ok(!srv.stdout.includes("[voice-signature]"), srv.stdout);
  } finally {
    await srv.stop();
  }
});
