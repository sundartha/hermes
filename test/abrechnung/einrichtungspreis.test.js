import assert from "node:assert/strict";
import { test } from "node:test";

import { kurz, mitHermes, oeffne, zahlungsstatus } from "../helpers/eigene-kasse.js";

const EINRICHTUNG_RUFNUMMER_CENT = 200;
const GEBUEHR_AUS_ALTER_EINSTELLUNG_CENT = 500;

test("Zahlungsstatus: numberSetupFeeCents ist 200 aus dem Katalog, nicht aus der alten Einstellung", async () => {
  await mitHermes(
    "ohne_abo",
    async (hermes) => {
      const { numberSetupFeeCents } = await zahlungsstatus(hermes);
      assert.equal(numberSetupFeeCents, EINRICHTUNG_RUFNUMMER_CENT, "der Betrag der Einrichtung Rufnummer kommt aus dem Katalog");
    },
    { abrechnung: { numberSetupFeeCents: GEBUEHR_AUS_ALTER_EINSTELLUNG_CENT } },
  );
});

test("Neukunde wählt Starter, aber der Preis Einrichtung Rufnummer ist nicht eingestellt: 500 setup_price_unconfigured, und Stripe wird nicht gefragt", async () => {
  await mitHermes(
    "ohne_abo",
    async (hermes, stripe) => {
      assert.deepEqual(kurz(await oeffne(hermes)), { status: 500, koerper: { error: "setup_price_unconfigured" } });
      assert.deepEqual(stripe.aufrufe, [], "ohne Preis Einrichtung Rufnummer entsteht keine Checkout-Session");
    },
    { abrechnung: { stripeNumberSetupPriceId: "" } },
  );
});
