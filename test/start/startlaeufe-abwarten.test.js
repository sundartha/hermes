import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BREVO_ABO_MESSUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { seedState, STRIPE_BOOT_ENV } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const HTTP_OK = 200;

const ZEITQUELLE = new URL("../../src/utils/zeitquelle.ts", import.meta.url).href;
const UHR_STEHT_AB_DEM_START = {
  NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(`import { steuereTestUhr } from "${ZEITQUELLE}"; steuereTestUhr({ art: "anhalten" });`)}`,
};

const KUNDE_MIT_DEUTSCHER_NUMMER = {
  tenants: [{ id: "t_startlauf", status: "active", kycLevel: "card", ownerName: "Start Lauf" }],
  numbers: [{ id: "num_startlauf", tenantId: "t_startlauf", e164: "+4915799990041", provider: "telnyx", status: "active", providerNumberId: "pn_startlauf", country: "DE" }],
};

const STARTLAEUFE = [
  {
    lauf: "der Tausch einer deutschen Kundennummer",
    dienst: "Telnyx",
    anfrage: { methode: "GET", pfad: "/v2/available_phone_numbers" },
    env: { PROVISIONING_ENABLED: "true", TELNYX_CONNECTION_ID: "startlauf-verbindung" },
    bestand: KUNDE_MIT_DEUTSCHER_NUMMER,
  },
  {
    lauf: "die Prüfung der Rufnummern",
    dienst: "ElevenLabs",
    anfrage: { methode: "GET", pfad: "/v1/convai/phone-numbers" },
    env: {},
    bestand: {},
  },
  {
    lauf: "die Probe des Mailversands",
    dienst: "Brevo",
    anfrage: { methode: "GET", pfad: "/v3/account" },
    env: { BREVO_API_KEY: BREVO_ABO_MESSUNG_SCHLUESSEL, MAIL_FROM: "hermes@startlauf.invalid" },
    bestand: {},
  },
  {
    lauf: "die Prüfung der Tarifpreise",
    dienst: "Stripe",
    anfrage: { methode: "GET", pfad: "/v1/prices/price_test_starter" },
    env: { ...STRIPE_BOOT_ENV, PAYMENT_ENABLED: "true", PRICE_DRIFT_MIN_INTERVAL_MS: "1" },
    bestand: {},
  },
];

for (const { lauf, dienst, anfrage, env, bestand } of STARTLAEUFE) {
  test(`Beim Start wartet ${lauf} auf ${dienst}: Hermes nimmt schon Anfragen an, und das Abwarten der Hintergrundarbeit endet erst nach der Antwort`, ZEITGRENZE, async (t) => {
    const nachbau = await starteNachbau(t);
    const gehalten = await nachbau.bestelle({ ...anfrage, ausbleibt: true });
    const srv = await starteHermesAufPglite({ env: { ...env, ...nachbau.umgebungFuerHermes, ...UHR_STEHT_AB_DEM_START }, seed: seedState(bestand) });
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
