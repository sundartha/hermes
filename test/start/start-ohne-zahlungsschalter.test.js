import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteHermesAufPglite, starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";

const HTTP_OK = 200;
const EREIGNIS = JSON.stringify({ id: "evt_start_ohne_schalter", type: "product.created", data: { object: {} } });

async function sendeSigniertesEreignis(srv) {
  const { rows } = await srv.sql("SELECT floor(extract(epoch FROM now()))::int AS jetzt", []);
  const zeit = rows[0].jetzt;
  const pruefsumme = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${EREIGNIS}`).digest("hex");
  return abrufMitFrist(`${srv.localUrl}/webhooks/stripe`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": `t=${zeit},v1=${pruefsumme}` },
    body: EREIGNIS,
  });
}

test("Start mit PAYMENT_ENABLED=false und vollstaendigen Stripe-Werten: der Stripe-Webhook nimmt ein signiertes Ereignis an, und der Start nennt keinen Zahlungsschalter", async () => {
  const srv = await starteHermesAufPglite({
    env: {
      PAYMENT_ENABLED: "false",
      SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
      WORKOS_API_BASE: "https://workos.start-ohne-schalter.invalid",
      STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
    },
  });
  try {
    const antwort = await sendeSigniertesEreignis(srv);
    assert.equal(antwort.status, HTTP_OK, "das signierte Ereignis wird angenommen");
    assert.doesNotMatch(
      srv.stdout,
      /PAYMENT_ENABLED|Zahlungsabwicklung/,
      "der Start darf keinen Zahlungsschalter melden, Zahlung ist immer an",
    );
  } finally {
    await srv.stop();
  }
});

test("Start ohne Stripe-Schluessel und mit unsinnigem PAYMENT_ENABLED: Hermes bricht nur wegen des Schluessels ab", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({
    env: { PAYMENT_ENABLED: "vielleicht", STRIPE_SECRET_KEY: "" },
  });
  assert.equal(code, 1, output);
  assert.match(output, /fehlt\/ungueltig: STRIPE_SECRET_KEY/);
  assert.doesNotMatch(output, /PAYMENT_ENABLED/, "PAYMENT_ENABLED wird nicht mehr gelesen und ist kein Abbruchgrund");
});
