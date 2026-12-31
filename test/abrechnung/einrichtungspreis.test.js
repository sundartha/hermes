import assert from "node:assert/strict";
import { test } from "node:test";

import { kurz, mitHermes, oeffne } from "../helpers/eigene-kasse.js";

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
