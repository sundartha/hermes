import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BREVO_ABO_MESSUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { UHR_STEHT_AB_DEM_START } from "../gemeinsam/uhr-steht-ab-dem-start.js";
import { STRIPE_BOOT_ENV } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const HTTP_OK = 200;

const STARTLAEUFE = [
  {
    lauf: "die Probe des Mailversands",
    dienst: "Brevo",
    anfrage: { methode: "GET", pfad: "/v3/account" },
    env: { BREVO_API_KEY: BREVO_ABO_MESSUNG_SCHLUESSEL, MAIL_FROM: "hermes@startlauf.invalid" },
  },
  {
    lauf: "die Prüfung der Tarifpreise",
    dienst: "Stripe",
    anfrage: { methode: "GET", pfad: "/v1/prices/price_test_starter" },
    env: { ...STRIPE_BOOT_ENV, PAYMENT_ENABLED: "true", PRICE_DRIFT_MIN_INTERVAL_MS: "1" },
  },
];

for (const { lauf, dienst, anfrage, env } of STARTLAEUFE) {
  test(`Beim Start wartet ${lauf} auf ${dienst}: Hermes nimmt schon Anfragen an, und das Abwarten der Hintergrundarbeit endet erst nach der Antwort`, ZEITGRENZE, async (t) => {
    const nachbau = await starteNachbau(t);
    const gehalten = await nachbau.bestelle({ ...anfrage, ausbleibt: true });
    const srv = await starteHermesAufTestdatenbank({ env: { ...env, ...nachbau.umgebungFuerHermes, ...UHR_STEHT_AB_DEM_START } });
    t.after(() => srv.stop());
    await nachbau.warteAufAnfragen(t, anfrage);

    let stand = `wartet auf ${dienst}`;
    const abgewartet = srv.hintergrund.abwarten().then(() => {
      stand = "abgewartet";
    });
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, HTTP_OK);
    await srv.leseSpeicher();
    assert.equal(stand, `wartet auf ${dienst}`, `${dienst} hat noch nicht geantwortet, der Lauf ist also noch nicht fertig`);

    await nachbau.nimmZurueck(gehalten);
    await abgewartet;
  });
}
