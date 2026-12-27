import assert from "node:assert/strict";
import { test } from "node:test";

import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const HTTP_BAD_REQUEST = 400;
const HTTP_TOO_MANY = 429;
const ANFRAGEN_JE_MINUTE = 2;
const FENSTER_S = 60;
const MS_JE_SEKUNDE = 1000;
const IM_FENSTER_VORGESTELLT_MS = 25_000;
const BIS_ZUM_FENSTERENDE_MS = 35_000;
const KIND_FRIST = { timeout: 60_000 };
const WEBHOOK_PFAD = "/webhooks/stripe";

const BREMSE_ENV = {
  RATE_LIMIT_PER_MIN: String(ANFRAGEN_JE_MINUTE),
  SERVER_INSTANCES: "1",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_API_BASE: "https://workos.anfragebremse.invalid",
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_API_BASE: "http://127.0.0.1:9",
  NUMBER_SETUP_FEE_CENTS: "500",
  ...PLAN_PRICE_BOOT_ENV,
};

const unsigniert = (srv) =>
  abrufMitFrist(`${srv.localUrl}${WEBHOOK_PFAD}`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=00" },
    body: "{}",
  });

async function gebremst(srv) {
  const antwort = await unsigniert(srv);
  assert.equal(antwort.status, HTTP_TOO_MANY);
  return Number(antwort.headers.get("retry-after"));
}

test("anfragebremse-folgt-der-test-uhr: bei angehaltener Uhr nennt die Bremse nach 25 s vorgestellter Zeit noch 35 s Wartezeit und laesst nach weiteren 35 s wieder durch", KIND_FRIST, async () => {
  const srv = await starteHermesAufPglite({ env: BREMSE_ENV });
  try {
    await uhrAnhalten(srv);
    for (let anfrage = 0; anfrage < ANFRAGEN_JE_MINUTE; anfrage += 1) {
      assert.equal((await unsigniert(srv)).status, HTTP_BAD_REQUEST, "bis zum Limit prueft Hermes die Signatur");
    }
    assert.equal(await gebremst(srv), FENSTER_S, "die erste gebremste Anfrage wartet das ganze Fenster von 60 s (RATE_WINDOW_MS in src/utils/middleware.ts)");

    await uhrVorstellen(srv, IM_FENSTER_VORGESTELLT_MS);
    assert.equal(
      await gebremst(srv),
      FENSTER_S - IM_FENSTER_VORGESTELLT_MS / MS_JE_SEKUNDE,
      "die Bremse rechnet mit der Zeitquelle: nach 25 s vorgestellter Test-Uhr bleiben vom Fenster genau 35 s Wartezeit",
    );

    await uhrVorstellen(srv, BIS_ZUM_FENSTERENDE_MS);
    assert.equal(
      (await unsigniert(srv)).status,
      HTTP_BAD_REQUEST,
      "ist das Fenster auf der Test-Uhr abgelaufen, laesst die Bremse die naechste Anfrage wieder bis zur Signaturpruefung durch",
    );
  } finally {
    await srv.stop();
  }
});
