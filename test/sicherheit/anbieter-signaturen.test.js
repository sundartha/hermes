import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, test } from "node:test";

import express from "express";
import { createRateLimiter } from "../../src/utils/middleware.ts";

import { makeStripeWebhookRoute } from "../../src/routes/stripe-webhook.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { OWNER_TEST_NUMBER, makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const STALE_SECONDS = 600;
const STRIPE_PATH = "/webhooks/stripe";
const STRIPE_SECRET = "whsec_sg07_echtes_geheimnis";
const FOREIGN_STRIPE_SECRET = `${STRIPE_SECRET}-fremd`;
const INCOMING_CALL = new URLSearchParams({
  CallSid: "CAsg05",
  From: "+4915112345678",
  To: OWNER_TEST_NUMBER.e164,
}).toString();
const STRIPE_EVENT = JSON.stringify({
  id: "evt_sg07",
  type: "sg07.unbekanntes_ereignis",
  data: { object: {} },
});

const telnyx = makeTelnyxSigner();
const hermes = {};

function stripeOnly(pruefprotokoll) {
  const app = express();
  app.use(createRateLimiter(1000));
  const keepRawBody = (req, _res, buf) => Object.assign(req, { rawBody: buf });
  const route = makeStripeWebhookRoute({
    sendeAlarm: () => {},
    config: withConfigNamespaces({ paymentEnabled: true, stripeWebhookSecret: STRIPE_SECRET }),
    audit: (ereignis, _req, detail) => pruefprotokoll.push([ereignis, detail]),
  });
  app.post(STRIPE_PATH, express.json({ verify: keepRawBody }), (req, res, next) => route(req, res).catch(next));
  return new Promise((listening) => {
    const server = app.listen(0, "127.0.0.1", () => listening(server));
  });
}

before(async () => {
  hermes.srv = await starteHermesAufTestdatenbank({
    env: { SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: telnyx.publicKeyBase64 },
  });
  hermes.pruefprotokoll = [];
  hermes.stripe = await stripeOnly(hermes.pruefprotokoll);
});

after(async () => {
  await hermes.srv?.stop();
  hermes.stripe?.close();
});

function sendTelnyx(signaturKopf) {
  return abrufMitFrist(`${hermes.srv.localUrl}/voice/incoming`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...signaturKopf,
    },
    body: INCOMING_CALL,
  });
}

function telnyxSignatur({ signer, timestamp }) {
  return { "telnyx-signature-ed25519": signer.sign(timestamp, INCOMING_CALL), "telnyx-timestamp": timestamp };
}

function sendStripeMitKopf(kopf) {
  return abrufMitFrist(`http://127.0.0.1:${hermes.stripe.address().port}${STRIPE_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": kopf },
    body: STRIPE_EVENT,
  });
}

function sendStripe({ secret, timestamp }) {
  const mac = crypto.createHmac("sha256", secret).update(`${timestamp}.${STRIPE_EVENT}`).digest("hex");
  return sendStripeMitKopf(`t=${timestamp},v1=${mac}`);
}

test("SG-05 Telnyx-Webhook ohne Signatur, mit falscher Signatur oder altem Zeitstempel wird mit 403 abgelehnt", async () => {
  const fresh = String(nowSeconds());
  const stale = String(nowSeconds() - STALE_SECONDS);

  const unsigned = await sendTelnyx({});
  const forged = await sendTelnyx(telnyxSignatur({ signer: makeTelnyxSigner(), timestamp: fresh }));
  const replayed = await sendTelnyx(telnyxSignatur({ signer: telnyx, timestamp: stale }));
  const genuine = await sendTelnyx(telnyxSignatur({ signer: telnyx, timestamp: fresh }));

  assert.equal(unsigned.status, HTTP_FORBIDDEN);
  assert.equal(forged.status, HTTP_FORBIDDEN);
  assert.equal(replayed.status, HTTP_FORBIDDEN);
  assert.equal(genuine.status, HTTP_OK);
});

test("SG-07 Stripe-Webhook mit falscher Signatur oder abgelaufenem Zeitstempel wird abgelehnt und steht im Pruefprotokoll", async () => {
  hermes.pruefprotokoll.length = 0;
  const now = nowSeconds();

  const forged = await sendStripe({ secret: FOREIGN_STRIPE_SECRET, timestamp: now });
  const replayed = await sendStripe({ secret: STRIPE_SECRET, timestamp: now - STALE_SECONDS });
  const genuine = await sendStripe({ secret: STRIPE_SECRET, timestamp: now });

  assert.equal(forged.status, HTTP_BAD_REQUEST);
  assert.equal(replayed.status, HTTP_BAD_REQUEST);
  assert.deepEqual(await genuine.json(), { received: true });
  assert.deepEqual(hermes.pruefprotokoll.filter(([ereignis]) => ereignis === "stripe_webhook_rejected"), [
    ["stripe_webhook_rejected", "signature"],
    ["stripe_webhook_rejected", "signature"],
  ]);
});

test("SG-07 Stripe-Webhook mit einer Signatur, die kein Hex ist, wird mit 400 abgelehnt", async () => {
  const unlesbar = await sendStripeMitKopf(`t=${nowSeconds()},v1=${"z".repeat(64)}`);

  assert.equal(unlesbar.status, HTTP_BAD_REQUEST);
  assert.deepEqual(await unlesbar.json(), { error: "invalid_signature" });
});
