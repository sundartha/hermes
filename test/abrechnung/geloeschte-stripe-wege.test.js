import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitHermes, sende, zahlungsstatus } from "../helpers/eigene-kasse.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_NOT_FOUND = 404;

const STARTER = { plan: "starter" };

const GELOESCHT = [
  { weg: "die alte Stripe-Bezahlseite", methode: "POST", pfad: "/api/self-service/billing/setup-checkout", body: STARTER },
  { weg: "das Direkt-Abo", methode: "POST", pfad: "/api/self-service/billing/subscribe", body: STARTER },
  { weg: "das Stripe-Kundenportal", methode: "GET", pfad: "/api/self-service/billing/portal" },
  { weg: "das Stripe-Kundenportal zum Kündigen", methode: "GET", pfad: "/api/self-service/billing/portal?ziel=kuendigen" },
  { weg: "das Stripe-Kundenportal zum Wechsel auf Pro", methode: "GET", pfad: "/api/self-service/billing/portal?ziel=pro" },
];

for (const { weg, methode, pfad, body } of GELOESCHT) {
  for (const zustand of ["ohne_abo", "aktiv"]) {
    test(`Angemeldeter Kunde (${zustand}) ruft ${weg} auf: den Weg gibt es nicht mehr (404), Stripe wird nicht gefragt, sein Abo-Zustand bleibt`, async () => {
      await mitHermes(zustand, async (hermes, stripe) => {
        const antwort = await sende(hermes, pfad, { methode, body });

        assert.equal(antwort.status, HTTP_NOT_FOUND, `${methode} ${pfad} ist gelöscht, antwortet aber ${antwort.status} ${antwort.roh}`);
        assert.deepEqual(stripe.aufrufe, [], "gekauft und verwaltet wird nur auf unserer Seite");
        assert.equal((await zahlungsstatus(hermes)).zustand, zustand);
      });
    });
  }

  test(`Ohne Anmeldung antwortet ${weg} ebenfalls 404, statt eine Anmeldung zu verlangen`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      const antwort = await sende(hermes, pfad, { methode, body, cookies: [] });

      assert.equal(antwort.status, HTTP_NOT_FOUND, `${methode} ${pfad} ist gelöscht, antwortet aber ${antwort.status} ${antwort.roh}`);
      assert.deepEqual(stripe.aufrufe, []);
    });
  });
}

test("Interne Karten-Routen sind gelöscht: POST /api/billing/setup-checkout und GET /api/billing/checkout-return antworten auch vom eigenen Rechner 404", async () => {
  const srv = await starteHermesAufTestdatenbank();
  try {
    const sitzung = await abrufMitFrist(`${srv.localUrl}/api/billing/setup-checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(sitzung.status, HTTP_NOT_FOUND, "POST /api/billing/setup-checkout ist gelöscht und antwortet 404");
    const rueckkehr = await abrufMitFrist(`${srv.localUrl}/api/billing/checkout-return?session_id=cs_intern`);
    assert.equal(rueckkehr.status, HTTP_NOT_FOUND, "GET /api/billing/checkout-return ist gelöscht und antwortet 404");
  } finally {
    await srv.stop();
  }
});
