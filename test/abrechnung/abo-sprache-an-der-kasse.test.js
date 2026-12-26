import assert from "node:assert/strict";
import { test } from "node:test";

import { KASSE, mitHermes, sende } from "../helpers/eigene-kasse.js";

const SPRACHE_AM_ABO = "subscription_data[metadata][sprache]";
const SPRACHEN = [
  ["de", "de"],
  ["DE", "de"],
  ["de-AT", "de"],
  ["en", "en"],
  ["en-GB", "en"],
  ["fr", "en"],
  [1, "en"],
  ["", "en"],
  [undefined, "en"],
];

test("Abo abschließen: die Zahlungsfelder kommen in der Sprache der Seite, und sie steht für spätere Mails am Abo; ohne oder mit fremder Sprache gilt Englisch", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    stripe.kenntKundenNichtMehr();
    for (const [sprache, erwartet] of SPRACHEN) {
      const fall = `Sprache ${JSON.stringify(sprache)}`;
      const antwort = await sende(hermes, KASSE, { body: { plan: "starter", sprache } });
      assert.equal(antwort.status, 200, `${fall}: ${antwort.roh}`);

      const { felder } = stripe.angelegt().at(-1);
      assert.equal(felder.get("locale"), erwartet, `${fall}: Zahlungsfelder von Stripe`);
      assert.equal(felder.get(SPRACHE_AM_ABO), erwartet, `${fall}: die Sprache steht als ${SPRACHE_AM_ABO} am Abo`);
      assert.equal(felder.get("subscription_data[metadata][plan_slug]"), "starter", `${fall}: der Tarif steht am Abo`);
    }
    assert.equal(stripe.angelegt().length, SPRACHEN.length, "je Aufruf genau eine Sitzung");
    assert.equal(stripe.vorgaenge("kundeAnlegen").length, 1, "der Stripe-Kunde wird in diesem Ablauf angelegt");
    for (const { pfad, felder } of stripe.aufrufe) {
      const amKunden = [...felder.keys()].filter((feld) => feld.startsWith("preferred_locales"));
      assert.deepEqual(amKunden, [], `kein preferred_locales an ${pfad}`);
    }
  });
});
